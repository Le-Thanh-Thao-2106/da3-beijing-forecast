"""Reproduce the persistence comparison, weather ablation, and held-out replays."""

import argparse
import contextlib
import json
import sqlite3
import tempfile
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from threadpoolctl import threadpool_limits

from backend.features import FEATURES
from training.prepare import prepare_by_station
from training.train import TEST_END, VALID_END, score

WEATHER = {"temperature", "pressure", "dew_point", "rain", "wind_speed"}
REPLAY_FEATURES = (
    "pm25", "pm25_lag_1", "pm25_lag_24", "pm25_roll_mean_3", "pm25_roll_mean_24",
    "temperature", "pressure", "rain", "wind_speed",
)
COMPARISONS = ("baseline_lag_1", "persistence", "random_forest", "voting", "stacking", "rf_without_weather")
VOTING_WEIGHTS = [0.4, 0.35, 0.25]
REDUCED = [column for column in FEATURES if column not in WEATHER]


def weather_subset(rows, stations):
    indicators = rows["station"].to_numpy()[:, None] == stations
    numeric = rows[REDUCED[1:]].to_numpy(dtype=np.float32)
    return np.column_stack((indicators, numeric))


def metrics(test):
    return {
        field: {"overall": score(test["target"], test[field]), "stations": {
            name: score(rows["target"], rows[field]) for name, rows in test.groupby("station")
        }}
        for field in COMPARISONS
    }


def write_replays(parts, predict, path):
    scores = []
    with contextlib.closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE comparison (
                station TEXT NOT NULL, origin TEXT NOT NULL, target_time TEXT NOT NULL,
                actual REAL NOT NULL, observed REAL,
                baseline_lag_1 REAL NOT NULL, persistence REAL NOT NULL,
                random_forest REAL NOT NULL, extra_trees REAL NOT NULL,
                hist_gradient_boosting REAL NOT NULL, voting REAL NOT NULL,
                stacking REAL NOT NULL, rf_without_weather REAL NOT NULL,
                inputs TEXT NOT NULL, PRIMARY KEY (station, origin)
            ) WITHOUT ROWID;
        """)
        for path in parts:
            test = pd.read_pickle(path)
            predict(test)
            db.executemany("INSERT INTO comparison VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                (row.station, row.source_datetime.isoformat(), row.target_time.isoformat(), row.target,
                 row.observed_pm25 if np.isfinite(row.observed_pm25) else None,
                 row.baseline_lag_1, row.persistence, row.random_forest, row.extra_trees,
                 row.hist_gradient_boosting, row.voting, row.stacking, row.rf_without_weather,
                 json.dumps([round(getattr(row, field), 3) for field in REPLAY_FEATURES], separators=(",", ":")))
                for row in test.itertuples(index=False)
            ))
            scores.append(test[["station", "target", *COMPARISONS]].copy())
    return pd.concat(scores, ignore_index=True)


def prepare_parts(archive, directory):
    train_parts, test_parts, clock_parts, index_parts, stations = [], [], [], [], []
    training_offset = 0
    for rows, audit in prepare_by_station(archive):
        station = audit["station"]
        stations.append(station)
        is_train = (rows["target_time"] < VALID_END).to_numpy()
        training = rows.loc[is_train, [*REDUCED, "target"]]
        indices = np.full(len(rows), -1, dtype=np.int32)
        indices[is_train] = np.arange(training_offset, training_offset + len(training))
        train_path, test_path = directory / f"{station}-train.pkl", directory / f"{station}-test.pkl"
        training.to_pickle(train_path)
        rows.loc[(rows["source_datetime"] >= VALID_END) & (rows["target_time"] < TEST_END)].to_pickle(test_path)
        train_parts.append(train_path)
        test_parts.append(test_path)
        clock_parts.append(rows["source_datetime"].to_numpy().copy())
        index_parts.append(indices)
        training_offset += len(training)
    if len(set(stations)) != 12 or not training_offset:
        raise ValueError("Expected data from 12 stations")
    order = np.concatenate(index_parts)[np.argsort(np.concatenate(clock_parts), kind="quicksort")]
    return train_parts, test_parts, order[order >= 0], np.array(sorted(stations))


def train_ablated(train_parts, test_parts, order, stations, directory, trees):
    inputs = np.memmap(directory / "training.bin", mode="w+", dtype=np.float32,
                       shape=(len(order), len(stations) + len(REDUCED) - 1))
    target = np.empty(len(order))
    positions = np.argsort(order)
    offset = 0
    for path in train_parts:
        part = pd.read_pickle(path)
        destination = positions[offset:offset + len(part)]
        inputs[destination] = weather_subset(part, stations)
        target[destination] = part["target"].to_numpy()
        offset += len(part)
    model = RandomForestRegressor(n_estimators=trees, max_depth=15, min_samples_leaf=8,
                                  max_features=0.7, n_jobs=1, random_state=42)
    model.fit(inputs, target)
    del inputs
    for path in test_parts:
        part = pd.read_pickle(path)
        part["rf_without_weather"] = np.maximum(model.predict(weather_subset(part, stations)), 0)
        part.to_pickle(path)


def run(archive, artifacts):
    metadata = json.loads((artifacts / "metrics.json").read_text(encoding="utf-8"))
    draft_db = artifacts / "research-build.sqlite"
    if draft_db.exists():
        raise FileExistsError(f"Remove the unfinished build {draft_db} before retrying")

    def predict(test):
        frame = test[FEATURES]
        components = np.column_stack([model.predict(frame) for model in stacked.estimators])
        test["random_forest"] = np.maximum(components[:, 0], 0)
        test["extra_trees"], test["hist_gradient_boosting"] = components[:, 1], components[:, 2]
        test["voting"] = np.maximum(components @ np.array(VOTING_WEIGHTS), 0)
        test["stacking"] = np.maximum(stacked.meta_model.predict(components), 0)
        test["baseline_lag_1"] = test["pm25_lag_1"]
        test["persistence"] = test["pm25"]

    with threadpool_limits(limits=1), tempfile.TemporaryDirectory() as scratch:
        directory = Path(scratch)
        train_parts, test_parts, order, stations = prepare_parts(archive, directory)
        print(f"Prepared {len(order):,} training samples", flush=True)
        train_ablated(train_parts, test_parts, order, stations, directory, metadata["trees"])
        print("Weather ablation trained", flush=True)
        stacked = joblib.load(artifacts / "stacking.joblib")
        for pipeline in stacked.estimators[:2]:
            pipeline.steps[-1][1].n_jobs = 1
        test = write_replays(test_parts, predict, draft_db)
    if len(test) != metadata["counts"]["test"]:
        raise ValueError("Holdout samples differ from the trained model metadata")
    results = {
        "model_version": metadata["version"],
        "test_period": ["2016-09-01", "2017-02-28"],
        "test_samples": len(test),
        "test": metrics(test),
        "replay_features": REPLAY_FEATURES,
        "voting_weights": VOTING_WEIGHTS,
        "stacking_weights": stacked.meta_model.coef_.tolist(),
        "stacking_intercept": float(stacked.meta_model.intercept_),
        "weather_features_removed": sorted(WEATHER),
    }
    for name in ("random_forest", "voting", "stacking"):
        if abs(results["test"][name]["overall"]["rmse"] - metadata["test"][name]["overall"]["rmse"]) > 1e-5:
            raise ValueError(f"Published {name} scores could not be reproduced")
    draft_db.replace(artifacts / "research.sqlite")
    draft_json = artifacts / "research-build.json"
    draft_json.write_text(json.dumps(results, indent=2), encoding="utf-8")
    draft_json.replace(artifacts / "research.json")
    print({name: round(stats["overall"]["rmse"], 4) for name, stats in results["test"].items()}, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, default=Path("beijing-uci.zip"))
    parser.add_argument("--artifacts", type=Path, default=Path("artifacts"))
    args = parser.parse_args()
    run(args.archive, args.artifacts)
