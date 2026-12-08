import asyncio
import csv
import io
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.activity import Interaction, activity_rows, mirror_activity_batch, pending_activity
from backend.auth import Identity, LEGACY_SIGNOUT_CUTOFF_MS
from backend.main import FRONTEND, create_app
from backend.research import Research
from database.store import Store

STATIONS = (
    "Aotizhongxin", "Changping", "Dingling", "Dongsi", "Guanyuan", "Gucheng",
    "Huairou", "Nongzhanguan", "Shunyi", "Tiantan", "Wanliu", "Wanshouxigong",
)
DATA = Research(FRONTEND.parent / "artifacts")
ALLOWED = ("select_station", "history_range", "download_csv", "replay_play", "replay_jump",
           "evaluate_peaks", "model_filter")
IGNORED = ("overview", "stations", "replay", "peaks", "models", "profile", "guide", "map_layer", "replay_step")


@pytest.fixture(scope="module")
def research_client(tmp_path_factory):
    store = Store(None, tmp_path_factory.mktemp("forecast") / "data.sqlite")
    with TestClient(create_app(store=store, consume=False)) as client:
        yield client


@pytest.mark.parametrize("station", STATIONS)
@pytest.mark.parametrize("threshold", (35, 100, 300))
def test_peak_classification_partitions_actual_and_prediction(station, threshold):
    report = DATA.peak_report(threshold, station)
    assert report["station"] == station and report["threshold"] == threshold
    assert 0 <= report["hot_hours"] <= report["total"]
    for model in report["models"].values():
        assert model["correct"] + model["missed"] == report["hot_hours"]
        assert 0 <= model["false_alarm"] <= report["total"] - report["hot_hours"]
    for case in report["cases"]:
        assert case["station"] == station
        assert case["stacking"] < threshold <= case["actual"]


@pytest.mark.parametrize("station", STATIONS)
def test_station_export_contract(research_client, station):
    response = research_client.get(f"/api/v1/research/export/{station}")
    assert response.status_code == 200
    assert station + "-pm25-test.csv" in response.headers["content-disposition"]
    rows = list(csv.DictReader(io.StringIO(response.text)))
    with DATA.connection() as db:
        expected = db.execute("""
            SELECT COUNT(*) AS total, MIN(origin) AS first, MAX(origin) AS last
            FROM comparison WHERE station = ?
        """, (station,)).fetchone()
    assert len(rows) == expected["total"] > 1
    assert rows[0]["origin"] == expected["first"] and rows[-1]["origin"] == expected["last"]
    assert float(rows[0]["stacking_absolute_error"]) == pytest.approx(
        abs(float(rows[0]["actual"]) - float(rows[0]["stacking"])),
    )


@pytest.mark.parametrize("station", STATIONS)
@pytest.mark.parametrize("boundary", ("first", "last"))
def test_replay_never_exposes_observations_after_requested_hour(station, boundary):
    first, last = DATA.bounds(station)
    cutoff = first if boundary == "first" else last
    history = DATA.replay(station, cutoff, 24)
    assert history["forecasts"]
    assert all(datetime.fromisoformat(stamp) <= cutoff for stamp in history["observations"])
    for row in history["forecasts"]:
        origin = datetime.fromisoformat(row["origin"])
        target = datetime.fromisoformat(row["target_time"])
        assert origin <= cutoff and (target - origin).total_seconds() == 3600
        if target > cutoff:
            assert row["actual"] is None and row["absolute_error"] is None
        else:
            assert row["absolute_error"] == pytest.approx(abs(row["actual"] - row["prediction"]))


@pytest.mark.parametrize("action,allowed", [(item, True) for item in ALLOWED] + [(item, False) for item in IGNORED])
def test_activity_api_records_only_project_actions(action, allowed):
    from pydantic import ValidationError

    if allowed:
        assert Interaction(action=action).action == action
    else:
        with pytest.raises(ValidationError):
            Interaction(action=action)


def make_identity(store, transport=None):
    return Identity(store, FRONTEND, enabled=True, origin="https://da3.example.org",
                    portal="https://identity.example.org", authority="https://identity-api.example.org",
                    secret="fixture-only-identity-key-" * 2, transport=transport)


@pytest.mark.parametrize("marker", (None, "1", "1796740000000"), ids=("normal", "legacy", "after-logout"))
def test_handoff_transmits_verifiable_reauthentication_boundary(tmp_path, marker):
    store = Store(None, tmp_path / "sso.sqlite")
    auth = make_identity(store)
    with TestClient(create_app(store=store, consume=False, identity=auth), base_url=auth.origin,
                    follow_redirects=False) as client:
        if marker:
            client.cookies.set("da3_require_login", marker)
        trusted = client.get("/auth/launch", headers={"Referer": auth.portal + "/#du-an"})
        assert trusted.status_code == 307
        params = parse_qs(urlsplit(trusted.headers["Location"]).query)
        assert params["app"] == ["da3"] and len(params["state"][0]) == 43
        assert params.get("prompt") == (["login"] if marker else None)
        boundary = LEGACY_SIGNOUT_CUTOFF_MS if marker == "1" else marker
        assert params.get("reauth_after") == ([boundary] if boundary else None)
        direct = parse_qs(urlsplit(client.get("/auth/start").headers["Location"]).query)
        assert direct.get("prompt") == (["login"] if marker else None)
        assert direct.get("reauth_after") == ([boundary] if boundary else None)
        assert client.get("/auth/launch", headers={"Referer": auth.portal + ".invalid/"}).headers["Location"] == "/"


def test_activity_is_filtered_by_uuid_and_mirrored_after_failure(tmp_path):
    from backend.auth import hashed
    from time import time

    store = Store(None, tmp_path / "mirror.sqlite")
    store.initialize()
    when = datetime.now(timezone.utc).isoformat()
    member, other, admin = (str(UUID(int=i)) for i in (1, 2, 3))
    batch_calls = []

    def authority(request):
        import json

        payload = json.loads(request.content)
        if request.url.path.endswith("/workspace"):
            return httpx.Response(200, json={"is_admin": payload["account_id"] == admin})
        assert request.url.path.endswith("/da3/activity")
        assert request.headers["X-DA3-Client"] == auth.secret
        batch_calls.append(payload["events"])
        return httpx.Response(503 if len(batch_calls) == 1 else 204)

    auth = make_identity(store, httpx.MockTransport(authority))
    with store.connection() as db:
        db.executemany("INSERT INTO da3_activity VALUES (?, ?, ?, ?, ?, ?)", [
            (str(UUID(int=index)), account, "Trùng tên", "session", action, when)
            for index, account, action in [(10, member, "profile"), (11, member, "select_station"),
                                           (12, other, "download_csv")]
        ])
        db.executemany("INSERT INTO login_session VALUES (?, ?, ?, ?)", [
            (hashed(token), account, "Tên", int(time()) + 300)
            for token, account in [("a" * 43, admin), ("b" * 43, member)]
        ])

    with TestClient(create_app(store=store, consume=False, identity=auth), base_url=auth.origin) as client:
        url = "/api/v1/admin/activity"
        client.cookies.set("da3_session", "b" * 43)
        assert client.get(url, params={"account_id": other}).status_code == 403
        client.cookies.set("da3_session", "a" * 43)
        assert client.get(url, params={"account_id": "invalid-id"}).status_code == 422
        assert [row["action"] for row in client.get(url, params={"account_id": member}).json()["events"]] == ["select_station"]
        assert [row["action"] for row in client.get(url, params={"account_id": other}).json()["events"]] == ["download_csv"]
        assert len(client.get(url).json()["events"]) == 2
    assert len(activity_rows(store, None, 0)["events"]) == 2

    async def check_replication():
        async with httpx.AsyncClient(transport=auth.transport) as client:
            with pytest.raises(httpx.HTTPStatusError):
                await mirror_activity_batch(auth, client)
            assert len(pending_activity(store)) == 2
            assert await mirror_activity_batch(auth, client) == 2
            assert await mirror_activity_batch(auth, client) == 0
    asyncio.run(check_replication())
    assert batch_calls[0] == batch_calls[1]
    assert {row["action"] for row in batch_calls[0]} == {"select_station", "download_csv"}
    assert all(set(row) == {"event_id", "account_id", "action", "recorded_at"} for row in batch_calls[0])
