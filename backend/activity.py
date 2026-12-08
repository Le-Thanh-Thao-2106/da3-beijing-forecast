"""Store intentional product interactions under the authenticated DA3 account."""

from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict
from starlette.concurrency import run_in_threadpool

from backend.account_workspace import workspace_data
from backend.auth import SESSION, hashed

router = APIRouter(prefix="/api/v1")


class Interaction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal[
        "overview", "stations", "replay", "peaks", "models", "profile", "guide",
        "select_station", "history_range", "download_csv", "map_layer", "replay_play",
        "replay_jump", "replay_step", "evaluate_peaks", "model_filter",
    ]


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
        condition, params = ("WHERE account_id = ?", (account_id,)) if account_id else ("", ())
        sql = f"""
            SELECT display_name, action, recorded_at FROM da3_activity {condition}
            ORDER BY recorded_at DESC, event_id DESC LIMIT 51 OFFSET ?
        """
        rows = db.execute(store.sql(sql), (*params, offset)).fetchall()
    return {"events": [dict(row) for row in rows[:50]], "has_more": len(rows) > 50}


def activity_counts(store, account_ids):
    with store.connection() as db:
        totals = dict(db.execute("""
            SELECT count(*) AS actions, count(DISTINCT activity_session) AS sessions FROM da3_activity
        """).fetchone())
        if not account_ids:
            return totals, {}
        placeholders = ", ".join("?" for _ in account_ids)
        rows = db.execute(store.sql(f"""
            SELECT account_id, count(*) AS actions, count(DISTINCT activity_session) AS sessions
            FROM da3_activity WHERE account_id IN ({placeholders}) GROUP BY account_id
        """), tuple(account_ids)).fetchall()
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
async def admin_activity(request: Request, response: Response, offset: int = Query(0, ge=0, le=10000)):
    profile = await workspace_data(request, "profile")
    if not profile.get("is_admin"):
        raise HTTPException(403, "Tài khoản không có quyền quản trị DA3.")
    response.headers["Cache-Control"] = "no-store"
    return await run_in_threadpool(activity_rows, request.app.state.auth.store, None, offset)
