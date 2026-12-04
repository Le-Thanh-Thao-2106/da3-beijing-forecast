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
        assert "HttpOnly" in start.headers["set-cookie"] and "Secure" in start.headers["set-cookie"]
        params.update(parse_qs(urlsplit(start.headers["location"]).query))
        assert params["app"] == ["da3"]
        body = {"state": params["state"][0], "code": "a" * 43}
        assert client.post("/auth/exchange", json=body, headers={"Origin": "https://wrong.example.org"}).status_code == 403
        assert client.post("/auth/exchange", json={**body, "state": "b" * 43}, headers=origin).status_code == 401
        result = client.post("/auth/exchange", json=body, headers=origin)
        assert result.status_code == 200
        assert "HttpOnly" in result.headers.get_list("set-cookie")[0]
        assert client.post("/auth/exchange", json=body, headers=origin).status_code == 401
        assert exchanges == ["a" * 43]
        assert client.get("/auth/me").json()["user"]["account_id"] == "existing-identity-user"
        assert client.get("/api/v1/dashboard").status_code == 200
        assert client.post("/auth/logout").status_code == 403
        assert client.post("/auth/logout", headers=origin).status_code == 303
        assert client.get("/api/v1/dashboard").status_code == 401
