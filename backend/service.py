import json
from datetime import timedelta
from pathlib import Path

import joblib
import pandas as pd
import sklearn
from threadpoolctl import threadpool_limits

from backend.features import FEATURES, LOOKBACK, hourly_features


class ForecastService:
    def __init__(self, folder: Path, model_name: str | None = None):
        self.metadata = {}
        self.model = None
        self.version = ""
        metadata_path = folder / "metrics.json"
        if not metadata_path.is_file():
            return
        self.metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        selected = model_name or self.metadata["selected_model"]
        if selected not in {"random_forest", "voting", "stacking"}:
            raise ValueError("Unexpected model name")
        if self.metadata["features"] != FEATURES or self.metadata["scikit_learn"] != sklearn.__version__:
            raise ValueError("Model metadata does not match runtime features or scikit-learn")
        self.model = joblib.load(folder / f"{selected}.joblib")
        for pipeline in getattr(self.model, "estimators", [self.model]):
            estimator = pipeline.steps[-1][1]
            if hasattr(estimator, "n_jobs"):
                estimator.n_jobs = 1
        self.version = f"{self.metadata['version']}:{selected}"
        self.metadata["serving_model"] = selected

    def predict(self, stored, event):
        if self.model is None or len(stored) < 25:
            return []
        rows = []
        for record in stored:
            row = json.loads(record["payload"])
            row["source_datetime"] = pd.Timestamp(record["source_time"]).tz_localize(None)
            rows.append(row)
        current = {row.station for row in event.observations}
        ready = []
        for station, frame in pd.DataFrame(rows).groupby("station"):
            frame = frame.drop_duplicates("source_datetime", keep="last")
            if station in current and len(frame) >= 25:
                ready.append(hourly_features(frame).iloc[-1][FEATURES])
        features = pd.DataFrame(ready, columns=FEATURES).dropna()
        if features.empty:
            return []
        with threadpool_limits(limits=1):
            values = self.model.predict(features).clip(min=0)
        return [
            {"station": station, "target_time": (event.source_datetime + timedelta(hours=1)).isoformat(),
             "predicted": float(value), "model_version": self.version}
            for station, value in zip(features["station"], values)
        ]

    def ingest(self, store, event):
        since = event.source_datetime - timedelta(hours=LOOKBACK - 1)
        return store.write_event(event, self.predict, since.isoformat())
