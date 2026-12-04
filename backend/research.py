import csv
import io
import json
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from backend.schemas import BEIJING

router = APIRouter(prefix="/api/v1/research", tags=["research"])
COMPONENTS = ("random_forest", "extra_trees", "hist_gradient_boosting")
EXPERIMENT_MODELS = ("persistence", "random_forest", "voting", "stacking")


class Research:
    def __init__(self, folder: Path):
        self.path = folder / "research.sqlite"
        document = folder / "research.json"
        self.metadata = json.loads(document.read_text(encoding="utf-8")) if document.is_file() else {}

    def connection(self):
        if not self.metadata or not self.path.is_file():
            raise HTTPException(503, "Chưa có dữ liệu thực nghiệm.")
        db = sqlite3.connect(self.path.resolve().as_uri() + "?mode=ro", uri=True)
        db.row_factory = sqlite3.Row
        return closing(db)

    def stations(self):
        return sorted(self.metadata.get("test", {}).get("stacking", {}).get("stations", {}))

    def verify_station(self, station):
        if station not in self.stations():
            raise HTTPException(404, "Không tìm thấy trạm trong tập kiểm thử.")

    def peak_report(self, threshold, station):
        if station:
            self.verify_station(station)
        expressions = []
        for model in EXPERIMENT_MODELS:
            expressions.extend([
                f"SUM(actual >= :threshold AND {model} >= :threshold) AS {model}_correct",
                f"SUM(actual >= :threshold AND {model} < :threshold) AS {model}_missed",
                f"SUM(actual < :threshold AND {model} >= :threshold) AS {model}_false_alarm",
            ])
        query = "SELECT COUNT(*) AS total, SUM(actual >= :threshold) AS hot, " + ", ".join(expressions)
        where = " WHERE station = :station" if station else ""
        with self.connection() as db:
            params = {"threshold": threshold, "station": station}
            counts = db.execute(query + " FROM comparison" + where, params).fetchone()
            cases = db.execute("""
                SELECT station, origin, target_time, actual, stacking, random_forest
                FROM comparison
                WHERE actual >= :threshold AND stacking < :threshold
            """ + (" AND station = :station" if station else "") + """
                ORDER BY actual - stacking DESC, station, origin LIMIT 5
            """, params).fetchall()
        return {
            "threshold": threshold, "station": station, "total": counts["total"],
            "hot_hours": counts["hot"] or 0,
            "models": {name: {
                key: counts[f"{name}_{key}"] or 0 for key in ("correct", "missed", "false_alarm")
            } for name in EXPERIMENT_MODELS},
            "cases": [dict(row) for row in cases],
        }

    def bounds(self, station):
        self.verify_station(station)
        with self.connection() as db:
            row = db.execute("SELECT MIN(origin) AS first, MAX(target_time) AS last FROM comparison WHERE station = ?",
                             (station,)).fetchone()
        return datetime.fromisoformat(row["first"]), datetime.fromisoformat(row["last"])

    def replay(self, station, cutoff, hours):
        first, last = self.bounds(station)
        if cutoff is None:
            cutoff = min(first + timedelta(hours=24), last)
        if cutoff < first or cutoff > last:
            raise HTTPException(422, "Giờ phát lại nằm ngoài tập kiểm thử.")
        start = max(first, cutoff - timedelta(hours=hours - 1))
        with self.connection() as db:
            rows = db.execute("""
                SELECT * FROM comparison WHERE station = ? AND origin >= ? AND origin <= ?
                ORDER BY origin
            """, (station, (start - timedelta(hours=1)).isoformat(), cutoff.isoformat())).fetchall()
        observations, forecasts = {}, []
        reference = None
        for row in rows:
            if row["target_time"] <= cutoff.isoformat():
                observations[row["target_time"]] = row["actual"]
            if row["origin"] < start.isoformat():
                continue
            if row["observed"] is not None:
                observations[row["origin"]] = row["observed"]
            matched = row["target_time"] <= cutoff.isoformat()
            forecast = {
                "origin": row["origin"], "target_time": row["target_time"], "prediction": row["stacking"],
                "absolute_error": abs(row["actual"] - row["stacking"]) if matched else None,
                "actual": row["actual"] if matched else None,
            }
            forecasts.append(forecast)
            if row["origin"] == cutoff.isoformat():
                reference = self.explanation(row)
        return {
            "station": station, "first": first.isoformat(), "last": last.isoformat(),
            "cutoff": cutoff.isoformat(), "observations": observations, "forecasts": forecasts,
            "explanation": reference,
        }

    def explanation(self, row):
        return {
            "features": dict(zip(self.metadata["replay_features"], json.loads(row["inputs"]), strict=True)),
            "components": {key: row[key] for key in COMPONENTS},
            "voting": row["voting"], "stacking": row["stacking"],
            "persistence": row["persistence"], "baseline_lag_1": row["baseline_lag_1"],
        }


@router.get("")
def metrics(request: Request):
    research = request.app.state.research
    if not research.metadata:
        raise HTTPException(503, "Chưa có số liệu thử nghiệm.")
    return {**research.metadata, "stations": research.stations()}


@router.get("/peaks")
def peaks(request: Request, threshold: Annotated[float, Query(ge=1, le=1000)] = 100,
          station: str | None = None):
    return request.app.state.research.peak_report(threshold, station)


@router.get("/replay/{station}")
def replay(station: str, request: Request, cutoff: datetime | None = None,
           hours: Annotated[int, Query(ge=12, le=168)] = 24):
    if cutoff is not None:
        if cutoff.tzinfo:
            cutoff = cutoff.astimezone(BEIJING).replace(tzinfo=None)
        if cutoff.minute or cutoff.second or cutoff.microsecond:
            raise HTTPException(422, "Chọn đúng giờ Bắc Kinh.")
    return request.app.state.research.replay(station, cutoff, hours)


@router.get("/export/{station}")
def export(station: str, request: Request):
    research = request.app.state.research
    research.verify_station(station)
    with research.connection() as db:
        rows = db.execute("""
            SELECT origin, target_time, observed, actual, persistence, random_forest, voting, stacking,
                   ABS(actual - stacking) AS stacking_absolute_error
            FROM comparison WHERE station = ? ORDER BY origin
        """, (station,)).fetchall()
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    if rows:
        writer.writerow(rows[0].keys())
        writer.writerows(rows)
    return Response(buffer.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{station}-pm25-test.csv"'})
