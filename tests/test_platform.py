import asyncio
import json
from datetime import timedelta

import httpx
import pandas as pd
from fastapi.testclient import TestClient

from backend.consumer import Consumer
from backend.features import FEATURES, MEASUREMENTS, hourly_features
from backend.main import create_app
from backend.schemas import Event
from database.store import Store


def test_features_use_clock_hours_and_raw_target():
    times = pd.date_range("2016-01-01", periods=28, freq="h")
    rows = pd.DataFrame({key: [100 + n for n in range(28)] for key in MEASUREMENTS})
    rows["station"], rows["source_datetime"] = "Dongsi", times
    rows.loc[27, "pm25"] = None
    frame = hourly_features(rows.drop(index=24))
    at_26 = frame.iloc[26]
    assert at_26["pm25_lag_2"] == 123
    assert at_26["pm25_roll_mean_3"] == (123 + 123 + 125) / 3
    assert pd.isna(at_26["target"])
    assert frame[FEATURES].iloc[26].notna().all()


class StubForecast:
    model = object()
    version = "test"
    metadata = {"selected_model": "stacking"}

    def ingest(self, store, event):
        def predict(_, item):
            return [{
                "station": "Dongsi", "target_time": (item.source_datetime + timedelta(hours=1)).isoformat(),
                "predicted": 20, "model_version": self.version,
            }]

        return store.write_event(event, predict, "2015-01-01")


def event(sequence, session="one", cycle=0):
    return Event(
        session_id=session, sequence=sequence, cycle=cycle,
        source_datetime=f"2016-01-01T0{sequence % 2}:00:00+08:00",
        observations=[{"station": "Dongsi", "pm25": 25 + sequence}],
    )


def test_sql_session_duplicate_match_and_api(tmp_path):
    store = Store(None, tmp_path / "observations.sqlite3")
    service = StubForecast()
    with TestClient(create_app(store, service, consume=False)) as client:
        home = client.get("/")
        assert home.status_code == 200 and "Bản đồ PM2.5 Bắc Kinh" in home.text
        map_data = client.get("/static/data/beijing.json").json()
        assert map_data["boundary"]["type"] == "Polygon"
        assert len(map_data["stations"]) == 12
        assert map_data["stations"]["Dongsi"] == [116.417, 39.929]
        assert client.get("/api/v1/dashboard").json()["observations"] == []
        assert service.ingest(store, event(0))
        assert not service.ingest(store, event(0))
        assert service.ingest(store, event(1))
        client.app.state.consumer.session = "one"
        assert client.get("/health").json()["last_sequence"] == 1
        assert client.get("/api/v1/history/Dongsi").json()["rows"][0]["absolute_error"] == 6
        assert client.get("/api/v1/forecasts/dongsi").json()["predicted"] == 20
        assert client.get("/api/v1/forecasts/unknown").status_code == 404
        assert service.ingest(store, event(0, "two", 1))
        client.app.state.consumer.session = "two"
        assert client.get("/health").json()["last_sequence"] == 0
        assert client.get("/api/v1/history/Dongsi").json()["rows"][0]["absolute_error"] is None


def test_backfill_recovers_expired_cursor(tmp_path):
    store = Store(None, tmp_path / "replay.sqlite3")
    store.initialize()
    consumer = Consumer(store, StubForecast(), "https://example.org", "wss://example.org")
    consumer.session = "one"
    after_values = []

    def mock(request):
        if request.url.path.endswith("/latest"):
            return httpx.Response(200, json={"session_id": "one", "sequence": 501})
        if request.url.path.endswith("/events"):
            after = int(request.url.params["after_sequence"])
            after_values.append(after)
            if after < 1:
                return httpx.Response(410)
            return httpx.Response(200, json={
                "session_id": "one", "count": 1, "events": [json.loads(event(501).model_dump_json())],
            })
        return httpx.Response(200, json={"session_id": "one", "event_count": 500})

    async def run():
        async with httpx.AsyncClient(base_url=consumer.http_url, transport=httpx.MockTransport(mock)) as client:
            await consumer.catch_up(client, {"events_url": "/api/v1/live/events"}, 0)

    asyncio.run(run())
    assert after_values == [0, 13]
    assert consumer.sequence == 501
    assert store.checkpoint("one") == 501
