import asyncio
import json
import logging

import httpx
from websockets.asyncio.client import connect

from backend.schemas import Event

log = logging.getLogger(__name__)


class Consumer:
    def __init__(self, store, service, http_url, ws_url):
        self.store = store
        self.service = service
        self.http_url = http_url
        self.ws_url = ws_url
        self.session = None
        self.sequence = None
        self.state = "connecting"

    async def get(self, http, path, **params):
        response = await http.get(path, params=params)
        response.raise_for_status()
        return response.json()

    async def ingest(self, payload):
        event = Event.model_validate(payload)
        if event.session_id != self.session:
            raise RuntimeError("Observation session changed")
        if self.sequence is not None and event.sequence <= self.sequence:
            return
        await asyncio.to_thread(self.service.ingest, self.store, event)
        self.sequence = event.sequence

    async def backfill(self, http, path, after, limit):
        page = await self.get(http, path, after_sequence=after, limit=limit)
        if page["session_id"] != self.session:
            raise RuntimeError("Observation session changed during backfill")
        for payload in sorted(page["events"], key=lambda item: item["sequence"]):
            await self.ingest(payload)
        return page["count"]

    async def catch_up(self, http, source, after):
        path = source["events_url"]
        while True:
            try:
                received = await self.backfill(http, path, after, 100)
            except httpx.HTTPStatusError as error:
                if error.response.status_code != 410:
                    raise
                latest = await self.get(http, "/api/v1/live/latest")
                state = await self.get(http, "/api/v1/live")
                if state["session_id"] != self.session or latest["session_id"] != self.session:
                    raise RuntimeError("Observation session changed after HTTP 410") from error
                # The source retains a limited ring buffer. Leave room for it to advance.
                available = max(1, state["event_count"] - 12)
                restart_after = max(-1, latest["sequence"] - available)
                if restart_after <= after:
                    raise
                log.warning("Expired source replay window; resuming after sequence %s", restart_after)
                after = restart_after
                continue
            if received < 100 or self.sequence is None or self.sequence <= after:
                return
            after = self.sequence

    async def follow(self, http):
        source = await self.get(http, "/api/v1/live")
        self.session = source["session_id"]
        self.sequence = await asyncio.to_thread(self.store.checkpoint, self.session)
        after = self.sequence if self.sequence is not None else max(-1, source["current_sequence"] - 49)
        self.state = "backfilling"
        await self.catch_up(http, source, after)
        async with connect(self.ws_url + source["websocket_url"], open_timeout=12) as socket:
            self.state = "live"
            while True:
                raw = await asyncio.wait_for(socket.recv(), timeout=35)
                payload = json.loads(raw)
                if not isinstance(payload, dict) or payload.get("event_type") != "air_quality.observation":
                    continue
                if payload["session_id"] != self.session:
                    raise RuntimeError("Observation session changed on WebSocket")
                if self.sequence is not None and payload["sequence"] > self.sequence + 1:
                    await self.catch_up(http, source, self.sequence)
                await self.ingest(payload)

    async def run(self):
        delay = 1
        async with httpx.AsyncClient(base_url=self.http_url, timeout=15) as http:
            while True:
                try:
                    await self.follow(http)
                except Exception as error:
                    if self.state == "live":
                        delay = 1
                    self.state = "reconnecting"
                    log.warning("Observation connection interrupted: %s", error)
                    await asyncio.sleep(delay)
                    delay = min(30, delay * 2)
