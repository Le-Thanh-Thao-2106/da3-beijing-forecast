from fastapi.testclient import TestClient

from backend.main import create_app
from database.store import Store

RESEARCH = "/api/v1/research"


def test_holdout_peaks_and_replay_release_actual_at_target_hour(tmp_path):
    store = Store(None, tmp_path / "research-tests.sqlite3")
    with TestClient(create_app(store, consume=False)) as client:
        page = client.get("/nghien-cuu")
        assert page.status_code == 200 and "Phát lại đợt PM2.5" in page.text
        meta = client.get(RESEARCH).json()
        assert meta["test_samples"] == 48902
        assert len(meta["stations"]) == 12
        assert meta["test"]["persistence"]["overall"]["count"] == meta["test"]["stacking"]["overall"]["count"]
        peaks = client.get(f"{RESEARCH}/peaks", params={"station": "Dongsi", "threshold": 100}).json()
        assert peaks["total"] > peaks["hot_hours"] > 0
        assert all(row["correct"] + row["missed"] == peaks["hot_hours"] for row in peaks["models"].values())
        case = peaks["cases"][0]
        url = f"{RESEARCH}/replay/Dongsi"
        before = client.get(url, params={"cutoff": case["origin"]}).json()
        assert max(before["observations"]) <= case["origin"]
        origin = next(row for row in before["forecasts"] if row["origin"] == case["origin"])
        assert origin["target_time"] == case["target_time"]
        assert origin["actual"] is None and origin["absolute_error"] is None
        assert before["explanation"]["stacking"] == origin["prediction"]
        assert "pm25_roll_mean_3" in before["explanation"]["features"]
        after = client.get(url, params={"cutoff": case["target_time"] + "+08:00"}).json()
        matched = next(row for row in after["forecasts"] if row["origin"] == case["origin"])
        assert matched["actual"] == case["actual"]
        assert matched["absolute_error"] == abs(case["actual"] - origin["prediction"])
        assert client.get(url, params={"cutoff": "2016-09-15T10:30"}).status_code == 422
        assert client.get(f"{RESEARCH}/replay/unknown").status_code == 404
        csv = client.get(f"{RESEARCH}/export/Dongsi")
        assert "Dongsi-pm25-test.csv" in csv.headers["content-disposition"]
        assert "stacking_absolute_error" in csv.text.splitlines()[0]
