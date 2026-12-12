"""Store intentional product interactions under the authenticated DA3 account."""

import asyncio
import logging
import os
from datetime import datetime, timezone
from typing import Literal, get_args
from uuid import UUID, uuid4

import httpx

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict
from starlette.concurrency import run_in_threadpool

from backend.account_workspace import workspace_data
from backend.auth import SESSION, hashed

router = APIRouter(prefix="/api/v1")
logger = logging.getLogger(__name__)
Action = Literal["select_station", "history_range", "download_csv", "replay_play", "replay_jump",
                 "evaluate_peaks", "model_filter"]
ACTION_PARAMS = get_args(Action)
ACTION_FILTER = "action IN (" + ", ".join("?" for _ in ACTION_PARAMS) + ")"


class Interaction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Action


@router.post("/activity", status_code=204)
def record_activity(request: Request, body: Interaction):
    auth = request.app.state.auth
    auth.check_origin(request)
    user = auth.user(request)
    if not user:
        raise HTTPException(401, "Vui lòng đăng nhập qua Identity Center.")
    session = hashed("da3-activity:" + request.cookies[SESSION])
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    with auth.store.connection() as db:
        db.execute(auth.store.sql("""
            INSERT INTO da3_activity (event_id, account_id, display_name, activity_session, action, recorded_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """), (str(uuid4()), user["account_id"], user["display_name"], session, body.action, now))
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


def activity_rows(store, account_id, offset):
    with store.connection() as db:
        condition, params = ("AND account_id = ?", (account_id,)) if account_id else ("", ())
        sql = f"""
            SELECT display_name, action, recorded_at FROM da3_activity
            WHERE {ACTION_FILTER} {condition}
            ORDER BY recorded_at DESC, event_id DESC LIMIT 51 OFFSET ?
        """
        rows = db.execute(store.sql(sql), (*ACTION_PARAMS, *params, offset)).fetchall()
    return {"events": [dict(row) for row in rows[:50]], "has_more": len(rows) > 50}


def activity_counts(store, account_ids):
    with store.connection() as db:
        totals = dict(db.execute(store.sql(f"""
            SELECT count(*) AS actions, count(DISTINCT activity_session) AS sessions
            FROM da3_activity WHERE {ACTION_FILTER}
        """), ACTION_PARAMS).fetchone())
        if not account_ids:
            return totals, {}
        placeholders = ", ".join("?" for _ in account_ids)
        rows = db.execute(store.sql(f"""
            SELECT account_id, count(*) AS actions, count(DISTINCT activity_session) AS sessions
            FROM da3_activity WHERE {ACTION_FILTER} AND account_id IN ({placeholders}) GROUP BY account_id
        """), (*ACTION_PARAMS, *account_ids)).fetchall()
    return totals, {row["account_id"]: dict(row) for row in rows}


@router.get("/activity")
async def my_activity(request: Request, response: Response, offset: int = Query(0, ge=0, le=10000)):
    auth = request.app.state.auth
    user = await run_in_threadpool(auth.user, request)
    if not user:
        raise HTTPException(401, "Vui lòng đăng nhập qua Identity Center.")
    response.headers["Cache-Control"] = "no-store"
    return await run_in_threadpool(activity_rows, auth.store, user["account_id"], offset)


@router.get("/admin/activity")
async def admin_activity(request: Request, response: Response, offset: int = Query(0, ge=0, le=10000),
                         account_id: UUID | None = None):
    profile = await workspace_data(request, "profile")
    if not profile.get("is_admin"):
        raise HTTPException(403, "Tài khoản không có quyền quản trị DA3.")
    response.headers["Cache-Control"] = "no-store"
    return await run_in_threadpool(
        activity_rows, request.app.state.auth.store, str(account_id) if account_id else None, offset,
    )


def pending_activity(store):
    with store.connection() as db:
        rows = db.execute(store.sql(f"""
            SELECT a.event_id, a.account_id, a.action, a.recorded_at
            FROM da3_activity a
            LEFT JOIN da3_activity_mirrored m ON m.event_id = a.event_id
            WHERE m.event_id IS NULL AND {ACTION_FILTER}
            ORDER BY a.recorded_at, a.event_id LIMIT 100
        """), ACTION_PARAMS).fetchall()
    return [dict(row) for row in rows]


def acknowledge_activity(store, events):
    with store.connection() as db:
        db.cursor().executemany(store.sql("""
            INSERT INTO da3_activity_mirrored (event_id) VALUES (?) ON CONFLICT (event_id) DO NOTHING
        """), [(row["event_id"],) for row in events])


async def mirror_activity_batch(auth, client):
    events = await run_in_threadpool(pending_activity, auth.store)
    if not events:
        return 0
    reports_url = os.environ.get("DA3_ACTIVITY_REPORT_URL", auth.authority).rstrip("/")
    response = await client.post(
        f"{reports_url}/account/portal/da3/activity",
        headers={"X-DA3-Client": auth.secret},
        json={"events": events},
    )
    if response.status_code != 204:
        response.raise_for_status()
        raise ValueError("DA3 activity service returned an unexpected status")
    await run_in_threadpool(acknowledge_activity, auth.store, events)
    return len(events)


async def mirror_activity(auth):
    if not os.environ.get("DA3_ACTIVITY_REPORT_URL", "") and auth.authority != "https://breast-cancer-da2-api.onrender.com":
        return
    async with httpx.AsyncClient(timeout=15, transport=auth.transport) as client:
        while True:
            try:
                count = await mirror_activity_batch(auth, client)
                if count < 100:
                    await asyncio.sleep(10)
            except Exception as error:
                logger.warning("DA3 activity synchronization will retry (%s)", type(error).__name__)
                await asyncio.sleep(30)
