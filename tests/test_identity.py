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
        assert client.post("/auth/logout", headers=origin).status_code == 303
        assert client.get("/api/v1/dashboard").status_code == 401
