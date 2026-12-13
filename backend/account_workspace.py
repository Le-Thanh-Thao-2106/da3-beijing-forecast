"""DA3 account pages backed by the shared Identity Center profile."""

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from backend.auth import SESSION, leave_project

router = APIRouter()
ACCOUNT_PAGES = {"/tai-khoan", "/tac-gia", "/quan-tri"}


async def workspace_data(request, view, search="", offset=0):
    auth = request.app.state.auth
    user = await run_in_threadpool(auth.user, request)
    if not user:
        raise HTTPException(401, "Vui lòng đăng nhập qua Identity Center.")
    if len(auth.secret) < 32:
        raise HTTPException(503, "DA3 chưa được kết nối với Identity Center.")
    try:
        async with httpx.AsyncClient(timeout=20, transport=auth.transport) as client:
            response = await client.post(
                f"{auth.authority}/account/portal/da3/workspace",
                headers={"X-DA3-Client": auth.secret},
                json={"account_id": user["account_id"], "view": view, "search": search, "offset": offset},
            )
            if response.status_code == 403:
                raise HTTPException(403, "Tài khoản không có quyền truy cập mục này.")
            response.raise_for_status()
            result = response.json()
            if view == "profile":
                auth.remember_menu(user["account_id"], result.get("is_admin"), result.get("site_owner"))
            return result
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "Không thể tải thông tin Identity Center.") from exc


@router.get("/api/v1/profile")
async def profile_data(request: Request):
    return JSONResponse(await workspace_data(request, "profile"), headers={"Cache-Control": "no-store"})


@router.get("/api/v1/admin")
async def administration_data(request: Request, search: str = Query("", max_length=100),
                              offset: int = Query(0, ge=0, le=10000)):
    from backend.activity import activity_counts

    data = await workspace_data(request, "admin", search.strip(), offset)
    users = data["users"]
    totals, counts = await run_in_threadpool(
        activity_counts, request.app.state.auth.store, [user["id"] for user in users if user.get("id")],
    )
    data["activity_totals"] = totals
    for user in users:
        stats = counts.get(user.get("id"), {})
        user.update(sessions=stats.get("sessions", 0), actions=stats.get("actions", 0))
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@router.get("/tai-khoan", include_in_schema=False)
def profile_page(request: Request):
    return request.app.state.auth.workspace_page(request, "profile.html")


@router.get("/tac-gia", include_in_schema=False)
def guide_page(request: Request):
    return request.app.state.auth.workspace_page(request, "author.html")


@router.get("/quan-tri", include_in_schema=False)
async def administration_page(request: Request):
    profile = await workspace_data(request, "profile")
    if not profile.get("is_admin"):
        raise HTTPException(403, "Tài khoản không có quyền quản trị DA3.")
    return await run_in_threadpool(request.app.state.auth.workspace_page, request, "admin.html")


class PasswordUpdate(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True, extra="forbid")
    current_password: str = Field(min_length=1, max_length=128, repr=False)
    password: str = Field(min_length=8, max_length=128, repr=False)


@router.post("/auth/password", status_code=204)
async def update_password(request: Request, body: PasswordUpdate):
    auth = request.app.state.auth
    auth.check_origin(request)
    user = await run_in_threadpool(auth.user, request)
    if not user:
        raise HTTPException(401, "Phiên đã hết hạn. Vui lòng đăng nhập lại.")
    if len(auth.secret) < 32:
        raise HTTPException(503, "DA3 chưa được kết nối với Identity Center.")
    try:
        async with httpx.AsyncClient(timeout=20, transport=auth.transport) as client:
            result = await client.post(
                f"{auth.authority}/account/portal/da3/password",
                headers={"X-DA3-Client": auth.secret},
                json={"account_id": user["account_id"], **body.model_dump()},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Chưa nhận được phản hồi. Nếu mật khẩu cũ không còn dùng được, hãy đăng nhập bằng mật khẩu mới.") from exc
    messages = {
        400: "Mật khẩu hiện tại không đúng.",
        403: "Tài khoản không có quyền đổi mật khẩu qua DA3.",
        422: "Thông tin mật khẩu không hợp lệ.",
        429: "Quá nhiều lần thử. Vui lòng thử lại sau vài phút.",
    }
    if result.status_code in messages:
        raise HTTPException(result.status_code, messages[result.status_code])
    if result.status_code != 204:
        raise HTTPException(503, "Identity Center tạm thời không thể đổi mật khẩu.")
    await run_in_threadpool(revoke_da3_sessions, auth, user["account_id"])
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    auth.clear_cookie(response, SESSION)
    return response


def revoke_da3_sessions(auth, account_id):
    with auth.store.connection() as conn:
        conn.execute(auth.store.sql("DELETE FROM login_session WHERE account_id = ?"), (account_id,))


@router.post("/auth/switch-account")
def switch_account(request: Request):
    return leave_project(request, "switch")
