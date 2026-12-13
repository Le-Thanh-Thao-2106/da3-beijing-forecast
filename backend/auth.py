import base64
import os
import re
import secrets
import time
from threading import Lock
from datetime import datetime
from hashlib import sha256
from html import escape
from typing import Literal
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
ATTEMPT = "da3_login"
SESSION = "da3_session"
REAUTH = "da3_require_login"
LEGACY_SIGNOUT_CUTOFF_MS = str(int(datetime.fromisoformat("2026-12-09T00:07:00+07:00").timestamp() * 1000))


def hashed(value):
    return sha256(value.encode()).hexdigest()


class Handoff(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)
    state: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    code: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")


class Identity:
    def __init__(self, store, frontend, *, enabled, origin, portal, authority, secret, transport=None):
        self.store, self.frontend = store, frontend
        self.enabled, self.origin, self.portal = enabled, origin, portal
        self.authority, self.secret, self.transport = authority, secret, transport
        self.secure = urlsplit(origin).scheme == "https"
        self._menu = {}
        self._menu_lock = Lock()

    def remember_menu(self, account, admin, owner):
        # Display flags only. Protected pages and APIs always check authorization separately.
        with self._menu_lock:
            if len(self._menu) >= 512:
                self._menu.pop(next(iter(self._menu)))
            self._menu[account] = (time.monotonic() + 90, admin is True, owner is True)

    def workspace_page(self, request, file):
        user = getattr(request.state, "da3_user", None)
        content = (self.frontend / file).read_text(encoding="utf-8")
        if user:
            with self._menu_lock:
                until, admin, owner = self._menu.get(user["account_id"], (0, False, False))
            refresh = until <= time.monotonic()
            attrs = ' data-member="1"'
            if refresh:
                attrs += ' data-refresh-menu="1"'
            if owner and not refresh:
                attrs += ' data-owner="1"'
            content = content.replace('<body class="workspace"', '<body class="workspace"' + attrs, 1)
            content = content.replace('data-account-link hidden', 'data-account-link')
            if admin and not refresh:
                content = content.replace('data-admin-link hidden', 'data-admin-link')
            content = content.replace('id="account" hidden', 'id="account"')
            content = content.replace('class="rail-name" hidden></span>',
                                      'class="rail-name">' + escape(user["display_name"]) + '</span>')
        avatar = "; img-src 'self' data:" if file == "profile.html" else ""
        return HTMLResponse(content, headers={
            "Cache-Control": "no-store", "Referrer-Policy": "same-origin",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" + avatar,
        })

    @classmethod
    def from_env(cls, store, frontend):
        return cls(
            store, frontend,
            enabled=os.getenv("DA3_AUTH_REQUIRED", "").lower() in {"1", "true", "yes"},
            origin=os.getenv("DA3_PUBLIC_ORIGIN", "http://127.0.0.1:8100").rstrip("/"),
            portal=os.getenv("IDENTITY_CENTER_URL", "https://thanhthao-identity-sso.onrender.com").rstrip("/"),
            authority=os.getenv("IDENTITY_API_URL", "https://thanhthao-identity-sso.onrender.com").rstrip("/"),
            secret=os.getenv("DA3_IDENTITY_SECRET", ""),
        )

    def user(self, request):
        if hasattr(request.state, "da3_user"):
            return request.state.da3_user
        cookie = request.cookies.get(SESSION, "")
        if not TOKEN.fullmatch(cookie):
            return None
        with self.store.connection() as conn:
            row = conn.execute(self.store.sql("""
                SELECT account_id, display_name FROM login_session WHERE token_hash = ? AND expires_at > ?
            """), (hashed(cookie), int(time.time()))).fetchone()
        return dict(row) if row else None

    def check_origin(self, request):
        if request.headers.get("origin") != self.origin:
            raise HTTPException(403, "Yêu cầu đăng nhập phải đến từ DA3.")

    def set_cookie(self, response, key, value, seconds=None):
        response.set_cookie(key, value, max_age=seconds, secure=self.secure, httponly=True, samesite="lax")

    def clear_cookie(self, response, key):
        response.delete_cookie(key, secure=self.secure, httponly=True, samesite="lax")

    def revoke_session(self, request):
        cookie = request.cookies.get(SESSION, "")
        if TOKEN.fullmatch(cookie):
            with self.store.connection() as conn:
                conn.execute(self.store.sql("DELETE FROM login_session WHERE token_hash = ?"), (hashed(cookie),))

    def login_page(self, request):
        self.revoke_session(request)
        response = self.page("login.html")
        self.clear_cookie(response, SESSION)
        return response

    def page(self, file, status=200, referrer_policy="no-referrer", *, local_avatar=False):
        avatar_policy = "; img-src 'self' data:" if local_avatar else ""
        return FileResponse(self.frontend / file, status_code=status, headers={
            "Cache-Control": "no-store", "Referrer-Policy": referrer_policy,
            "Content-Security-Policy": (
                "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" + avatar_policy
            ),
        })


router = APIRouter(prefix="/auth", include_in_schema=False)


@router.get("/start")
def start(request: Request):
    if not request.app.state.auth.enabled:
        return RedirectResponse("/")
    return begin_handoff(request)


@router.get("/launch")
def launch(request: Request):
    auth = request.app.state.auth
    if not auth.enabled:
        return RedirectResponse("/dashboard")
    if not request.headers.get("referer", "").startswith(auth.portal + "/"):
        return RedirectResponse("/", headers={"Cache-Control": "no-store"})
    return begin_handoff(request)


def begin_handoff(request: Request):
    auth = request.app.state.auth
    if len(auth.secret) < 32:
        return auth.page("login-unavailable.html", 503)
    auth.revoke_session(request)
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    now = int(time.time())
    with auth.store.connection() as conn:
        conn.execute(auth.store.sql("DELETE FROM login_attempt WHERE expires_at <= ?"), (now,))
        conn.execute(auth.store.sql("INSERT INTO login_attempt VALUES (?, ?, ?)"), (hashed(state), verifier, now + 600))
    challenge = base64.urlsafe_b64encode(sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    params = {"app": "da3", "state": state, "code_challenge": challenge, "origin": auth.origin}
    reauth = request.cookies.get(REAUTH, "")
    if reauth == "1" or re.fullmatch(r"[0-9]{13}", reauth):
        params["prompt"] = "login"
        params["reauth_after"] = LEGACY_SIGNOUT_CUTOFF_MS if reauth == "1" else reauth
    response = RedirectResponse(f"{auth.portal}/?{urlencode(params)}", headers={"Cache-Control": "no-store"})
    auth.clear_cookie(response, SESSION)
    auth.set_cookie(response, ATTEMPT, state, 600)
    return response


@router.get("/callback")
def callback(request: Request):
    return request.app.state.auth.page("auth-callback.html", referrer_policy="same-origin")


@router.post("/exchange")
async def exchange(request: Request, body: Handoff):
    auth = request.app.state.auth
    auth.check_origin(request)
    if not auth.enabled or len(auth.secret) < 32:
        raise HTTPException(503, "Tính năng đăng nhập chưa được cấu hình.")
    pending_cookie = request.cookies.get(ATTEMPT, "")
    if not TOKEN.fullmatch(pending_cookie) or not secrets.compare_digest(pending_cookie, body.state):
        raise HTTPException(401, "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.")
    with auth.store.connection() as conn:
        attempt = conn.execute(auth.store.sql("""
            DELETE FROM login_attempt WHERE state_hash = ? AND expires_at > ? RETURNING verifier
        """), (hashed(body.state), int(time.time()))).fetchone()
    if not attempt:
        raise HTTPException(401, "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.")
    try:
        async with httpx.AsyncClient(timeout=15, transport=auth.transport) as client:
            verification = await client.post(
                f"{auth.authority}/account/portal/da3/exchange", headers={"X-DA3-Client": auth.secret},
                json={"code": body.code, "verifier": attempt["verifier"]},
            )
            if verification.status_code in (400, 401, 403):
                raise HTTPException(401, "Identity Center không xác nhận phiên đăng nhập.")
            verification.raise_for_status()
            profile = verification.json()
            account, name = profile["account_id"], profile["display_name"]
            if not isinstance(account, str) or not account or not isinstance(name, str) or not name:
                raise ValueError("Invalid profile")
            expires = min(int(profile["expires_at"]), int(time.time()) + 8 * 3600)
    except (httpx.HTTPError, KeyError, ValueError, TypeError) as exc:
        raise HTTPException(503, "Chưa kết nối được dịch vụ xác thực.") from exc
    now = int(time.time())
    if expires <= now:
        raise HTTPException(401, "Phiên Identity Center đã hết hạn.")
    token = secrets.token_urlsafe(32)
    with auth.store.connection() as conn:
        conn.execute(auth.store.sql("DELETE FROM login_session WHERE expires_at <= ?"), (now,))
        conn.execute(auth.store.sql("INSERT INTO login_session VALUES (?, ?, ?, ?)"), (hashed(token), account, name[:160], expires))
    if "app_admin" in profile:
        auth.remember_menu(account, profile["app_admin"], profile.get("site_owner"))
    response = JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
    auth.set_cookie(response, SESSION, token)
    auth.clear_cookie(response, ATTEMPT)
    auth.clear_cookie(response, REAUTH)
    return response


@router.get("/me")
def me(request: Request):
    auth = request.app.state.auth
    return JSONResponse({"user": auth.user(request), "required": auth.enabled}, headers={"Cache-Control": "no-store"})


def leave_project(request: Request, mode: str):
    auth = request.app.state.auth
    auth.check_origin(request)
    auth.revoke_session(request)
    response = RedirectResponse(f"/auth/left/{mode}", status_code=303, headers={"Cache-Control": "no-store"})
    auth.clear_cookie(response, SESSION)
    auth.clear_cookie(response, ATTEMPT)
    auth.set_cookie(response, REAUTH, str(time.time_ns() // 1_000_000))
    return response


@router.get("/left/{mode}")
def signed_out_bridge(request: Request, mode: Literal["logout", "switch"]):
    auth = request.app.state.auth
    if request.headers.get("sec-fetch-site") != "same-origin" or not request.cookies.get(REAUTH):
        return RedirectResponse("/", status_code=303, headers={"Cache-Control": "no-store"})
    query = urlencode({"app": "da3", "mode": mode})
    destination = escape(f"{auth.portal}/session-exit.html?{query}", quote=True)
    return HTMLResponse(
        '<!doctype html><html lang="vi"><meta charset="utf-8"><title>Identity Center</title>'
        '<script src="/static/session-exit.js" defer></script>'
        f'<p><a id="identity-exit" href="{destination}">Tiếp tục với Identity Center</a></p></html>',
        headers={
            "Cache-Control": "no-store", "Referrer-Policy": "origin",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        },
    )


@router.post("/logout")
def logout(request: Request):
    return leave_project(request, "logout")
