import base64
import hashlib
import json
import time
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient

from backend.auth import Identity
from backend.main import FRONTEND, create_app
from database.store import Store


def test_login_state_exchange_and_logout(tmp_path):
    store = Store(None, tmp_path / "identity.sqlite3")
    secret = "fixture-only-identity-key-" * 2
    params = {}
    exchanges = []

    def authority(request):
        assert request.url.path == "/account/portal/da3/exchange"
        assert request.headers["X-DA3-Client"] == secret
        body = json.loads(request.content)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(body["verifier"].encode()).digest()).decode().rstrip("=")
        assert challenge == params["code_challenge"][0]
        assert body["code"] == "a" * 43
        exchanges.append(body["code"])
        return httpx.Response(200, json={
            "account_id": "existing-identity-user", "display_name": "Người dùng kiểm thử",
            "expires_at": int(time.time()) + 3600,
        })

    auth = Identity(store, FRONTEND, enabled=True, origin="https://da3.example.org",
                    portal="https://identity.example.org", authority="https://identity-api.example.org",
                    secret=secret, transport=httpx.MockTransport(authority))
    origin = {"Origin": auth.origin}
    with TestClient(create_app(store=store, consume=False, identity=auth),
                    base_url=auth.origin, follow_redirects=False) as client:
        for path in ("/", "/nghien-cuu"):
            login_page = client.get(path).text
            assert "Đăng nhập | Dự báo chất lượng không khí realtime" in login_page
            assert 'href="/auth/start"' in login_page
        assert client.get("/api/v1/research").status_code == 401
        assert client.get("/static/index.html").status_code == 404
        assert client.get("/api/v1/dashboard").status_code == 401
        assert client.get("/health").status_code == 200
        start = client.get("/auth/start")
        assert start.status_code == 307
        portal = urlsplit(start.headers["location"])
        assert portal.path == "/"
        direct = parse_qs(portal.query)
        assert direct["app"] == ["da3"]
        assert direct["origin"] == [auth.origin]
        assert len(direct["code_challenge"][0]) == 43
        assert client.cookies.get("da3_login") == direct["state"][0]
        assert client.get("/auth/launch").headers["location"] == "/"
        assert client.get("/auth/launch", headers={"Referer": f"{auth.portal}.evil.test/"}).headers["location"] == "/"
        portal_click = {"Referer": auth.portal + "/"}
        launch = client.get("/auth/launch", headers=portal_click)
        assert "HttpOnly" in launch.headers["set-cookie"] and "Secure" in launch.headers["set-cookie"]
        launch_url = urlsplit(launch.headers["location"])
        assert launch_url.path == "/"
        params.update(parse_qs(launch_url.query))
        assert params["app"] == ["da3"]
        body = {"state": params["state"][0], "code": "a" * 43}
        assert client.post("/auth/exchange", json=body, headers={"Origin": "https://wrong.example.org"}).status_code == 403
        assert client.post("/auth/exchange", json={**body, "state": "b" * 43}, headers=origin).status_code == 401
        result = client.post("/auth/exchange", json=body, headers=origin)
        assert result.status_code == 200
        session_cookie = result.headers.get_list("set-cookie")[0]
        assert "HttpOnly" in session_cookie and "Secure" in session_cookie
        assert "Max-Age" not in session_cookie and "expires=" not in session_cookie.lower()
        assert client.post("/auth/exchange", json=body, headers=origin).status_code == 401
        assert exchanges == ["a" * 43]
        assert client.get("/auth/me").json()["user"]["account_id"] == "existing-identity-user"
        assert client.get("/api/v1/dashboard").status_code == 200
        same_origin = {"Sec-Fetch-Site": "same-origin"}
        for path in ("/dashboard", "/nghien-cuu"):
            assert 'class="workspace"' in client.get(path, headers=same_origin).text
        assert 'class="workspace"' in client.get("/dashboard", headers={"Referer": auth.origin + "/auth/callback"}).text
        assert client.post("/auth/logout").status_code == 403

        def log_in_again():
            portal = urlsplit(client.get("/auth/launch", headers=portal_click).headers["location"])
            params.update(parse_qs(portal.query))
            assert client.post("/auth/exchange", json={**body, "state": params["state"][0]}, headers=origin).status_code == 200

        previous_token = client.cookies.get("da3_session")
        assert 'href="/auth/start"' in client.get("/").text
        assert client.get("/api/v1/dashboard", headers={"Cookie": f"da3_session={previous_token}"}).status_code == 401
        for path in ("/dashboard", "/nghien-cuu"):
            log_in_again()
            assert 'href="/auth/start"' in client.get(path, headers={"Sec-Fetch-Site": "none"}).text
            assert client.get("/api/v1/dashboard").status_code == 401

        log_in_again()
        logout = client.post("/auth/logout", headers=origin)
        assert logout.status_code == 303
        assert logout.headers["location"] == "/auth/left/logout"
        assert client.get(logout.headers["location"], headers={"Sec-Fetch-Site": "cross-site"}).status_code == 303
        bridge = client.get(logout.headers["location"], headers=same_origin)
        assert auth.portal + "/session-exit.html?app=da3&amp;mode=logout" in bridge.text
        assert bridge.headers["referrer-policy"] == "origin"
        assert client.get("/api/v1/dashboard").status_code == 401
        next_login = client.get("/auth/start")
        assert parse_qs(urlsplit(next_login.headers["location"]).query)["prompt"] == ["login"]
        log_in_again()
        normal_login = client.get("/auth/start")
        assert "prompt" not in parse_qs(urlsplit(normal_login.headers["location"]).query)
        log_in_again()
        switched = client.post("/auth/switch-account", headers=origin)
        assert switched.status_code == 303
        assert switched.headers["location"] == "/auth/left/switch"
        assert client.get(switched.headers["location"], headers={"Sec-Fetch-Site": "cross-site"}).status_code == 303
        bridge = client.get(switched.headers["location"], headers=same_origin)
        assert auth.portal + "/session-exit.html?app=da3&amp;mode=switch" in bridge.text
        assert client.get("/api/v1/dashboard").status_code == 401
        assert parse_qs(urlsplit(client.get("/auth/start").headers["location"]).query)["prompt"] == ["login"]


def test_account_workspace_requires_session_and_admin_role(tmp_path):
    from backend.auth import hashed

    store = Store(None, tmp_path / "workspace.sqlite3")
    member = "10000000-0000-4000-8000-000000000001"
    admin = "10000000-0000-4000-8000-000000000002"
    secret = "test-only-da3-workspace-secret-" * 2

    def authority(request):
        assert request.url.path == "/account/portal/da3/workspace"
        assert request.headers["X-DA3-Client"] == secret
        body = json.loads(request.content)
        user_id = body["account_id"]
        assert user_id in {member, admin}
        if body["view"] == "admin":
            if user_id != admin:
                return httpx.Response(403)
            assert (body["search"], body["offset"]) == ("Tên", 25)
            return httpx.Response(200, json={"users": [], "experiment_count": 6})
        return httpx.Response(200, json={"profile": {"id": user_id}, "is_admin": user_id == admin})

    auth = Identity(store, FRONTEND, enabled=True, origin="https://da3.example.org",
                    portal="https://identity.example.org", authority="https://identity-api.example.org",
                    secret=secret, transport=httpx.MockTransport(authority))
    with TestClient(create_app(store=store, consume=False, identity=auth),
                    base_url=auth.origin, follow_redirects=False) as client:
        for page in ("/tai-khoan", "/tac-gia", "/quan-tri"):
            assert 'href="/auth/start"' in client.get(page).text
        assert client.get("/api/v1/profile").status_code == 401
        assert client.get("/api/v1/admin").status_code == 401
        for user_id, token in ((member, "a" * 43), (admin, "b" * 43)):
            with store.connection() as db:
                db.execute("INSERT INTO login_session VALUES (?, ?, ?, ?)",
                           (hashed(token), user_id, "Tài khoản kiểm thử", int(time.time()) + 300))
        client.cookies.set("da3_session", "a" * 43)
        result = client.get("/api/v1/profile", params={"account_id": admin})
        assert result.json()["profile"]["id"] == member
        assert result.headers["cache-control"] == "no-store"
        page = client.get("/tai-khoan")
        assert "Hồ sơ của tôi" in page.text and "img-src 'self' data:" in page.headers["content-security-policy"]
        assert 'data-account-link hidden' not in page.text
        assert 'data-admin-link hidden' in page.text
        assert 'Phiên đăng nhập Identity Center' not in page.text
        assert "Hướng dẫn sử dụng" in client.get("/tac-gia").text
        assert client.get("/quan-tri").status_code == 403
        assert client.get("/api/v1/admin").status_code == 403
        client.cookies.set("da3_session", "b" * 43)
        assert "Quản trị hệ thống" in client.get("/quan-tri").text
        page = client.get("/tac-gia")
        assert 'data-admin-link hidden' not in page.text
        assert 'data-refresh-menu' not in page.text
        # UI hints cannot grant admin access.
        auth.remember_menu(member, True, True)
        client.cookies.set("da3_session", "a" * 43)
        assert client.get("/quan-tri").status_code == 403
        client.cookies.set("da3_session", "b" * 43)
        result = client.get("/api/v1/admin", params={"search": " Tên ", "offset": 25})
        assert result.json()["experiment_count"] == 6
        assert result.headers["cache-control"] == "no-store"


def test_da3_password_update_uses_session_and_revokes_local_sessions(tmp_path):
    from backend.auth import hashed

    store = Store(None, tmp_path / "password.sqlite3")
    account = "10000000-0000-4000-8000-000000000001"
    secret = "test-only-da3-password-secret-" * 2
    calls = []
    correct = {"current_password": "fixture-current-pass", "password": "fixture-new-pass"}

    def authority(request):
        assert request.url.path == "/account/portal/da3/password"
        assert request.headers["X-DA3-Client"] == secret
        body = json.loads(request.content)
        assert body["account_id"] == account
        calls.append(body)
        return httpx.Response(204 if body["current_password"] == correct["current_password"] else 400)

    auth = Identity(store, FRONTEND, enabled=True, origin="https://da3.example.org",
                    portal="https://identity.example.org", authority="https://identity-api.example.org",
                    secret=secret, transport=httpx.MockTransport(authority))
    with TestClient(create_app(store=store, consume=False, identity=auth),
                    base_url=auth.origin, follow_redirects=False) as client:
        headers = {"Origin": auth.origin}
        assert client.post("/auth/password", json=correct, headers=headers).status_code == 401
        for token in ("c" * 43, "d" * 43):
            with store.connection() as db:
                db.execute("INSERT INTO login_session VALUES (?, ?, ?, ?)",
                           (hashed(token), account, "Tài khoản kiểm thử", int(time.time()) + 300))
        client.cookies.set("da3_session", "c" * 43)
        assert client.post("/auth/password", json=correct, headers={"Origin": "https://other.example.org"}).status_code == 403
        data = {**correct, "password": "short"}
        invalid = client.post("/auth/password", json=data, headers=headers)
        assert invalid.status_code == 422
        assert "fixture-current-pass" not in invalid.text and "short" not in invalid.text
        assert not calls
        assert client.post("/auth/password", json={**correct, "current_password": "wrong-credential"},
                           headers=headers).status_code == 400
        assert client.get("/auth/me").json()["user"]
        changed = client.post("/auth/password", json=correct, headers=headers)
        assert changed.status_code == 204 and changed.headers["cache-control"] == "no-store"
        assert len(calls) == 2
        with store.connection() as db:
            assert db.execute("SELECT count(*) FROM login_session").fetchone()[0] == 0



def test_durable_activity_and_admin_counts(tmp_path):
    from backend.auth import hashed

    store = Store(None, tmp_path / "activity.sqlite3")
    admin = "administrator"
    member = "ordinary-user"

    def authority(request):
        body = json.loads(request.content)
        assert body["account_id"] in {admin, member}
        assert request.url.path == "/account/portal/da3/workspace"
        if body["view"] == "profile":
            return httpx.Response(200, json={"is_admin": body["account_id"] == admin})
        assert body["account_id"] == admin
        return httpx.Response(200, json={
            "users": [{"id": member}, {"id": admin}], "experiments": [{"title": "Voting"}],
        })

    auth = Identity(store, FRONTEND, enabled=True, origin="https://da3.example.org",
                    portal="https://identity.example.org", authority="https://identity-api.example.org",
                    secret="fixture-only-identity-key-" * 2, transport=httpx.MockTransport(authority))
    with TestClient(create_app(store=store, consume=False, identity=auth), base_url=auth.origin) as client:
        def record(action, token=None, origin=auth.origin, **extra):
            headers = {"Origin": origin}
            if token:
                headers["Cookie"] = "da3_session=" + token
            return client.post("/api/v1/activity", json={"action": action, **extra}, headers=headers)

        assert record("history_range").status_code == 401
        first, second, admin_token = (letter * 43 for letter in "abc")
        with store.connection() as db:
            db.executemany("INSERT INTO login_session VALUES (?, ?, ?, ?)", [
                (hashed(token), account, name, int(time.time()) + 3600)
                for token, account, name in [
                    (first, member, "Người dùng"), (second, member, "Người dùng"),
                    (admin_token, admin, "Quản trị"),
                ]
            ])
        assert record("history_range", first, origin="https://other.example.org").status_code == 403
        assert record("history_range", first, account_id=admin).status_code == 422
        assert record("unknown", first).status_code == 422
        assert record("history_range", first).status_code == 204
        assert record("select_station", first).status_code == 204
        assert record("replay_play", second).status_code == 204
        assert record("model_filter", admin_token).status_code == 204
        member_headers = {"Cookie": "da3_session=" + second}
        member_history = client.get("/api/v1/activity", headers=member_headers)
        assert member_history.headers["cache-control"] == "no-store"
        assert {event["action"] for event in member_history.json()["events"]} == {"history_range", "select_station", "replay_play"}
        assert client.get("/api/v1/admin/activity", headers=member_headers).status_code == 403
        admin_headers = {"Cookie": "da3_session=" + admin_token}
        history = client.get("/api/v1/admin/activity", headers=admin_headers).json()["events"]
        assert len(history) == 4
        assert all(set(row) == {"display_name", "recorded_at", "action"} for row in history)
        overview = client.get("/api/v1/admin", headers=admin_headers).json()
        assert overview["activity_totals"] == {"sessions": 3, "actions": 4}
        assert overview["users"] == [{"id": member, "sessions": 2, "actions": 3}, {"id": admin, "sessions": 1, "actions": 1}]
        assert overview["experiments"] == [{"title": "Voting"}]
