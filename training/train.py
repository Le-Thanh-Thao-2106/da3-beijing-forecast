import argparse
import json
import platform
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import ExtraTreesRegressor, HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder
from threadpoolctl import threadpool_limits

from backend.features import FEATURES
from backend.models import Ensemble
from training.prepare import prepare

TRAIN_END = pd.Timestamp("2016-01-01")
VALID_END = pd.Timestamp("2016-09-01")
TEST_END = pd.Timestamp("2017-03-01")


def fit_base(data, trees):
    settings = dict(n_estimators=trees, max_depth=15, min_samples_leaf=8, n_jobs=3, random_state=42)
    estimators = [
        RandomForestRegressor(max_features=0.7, **settings),
        ExtraTreesRegressor(max_features=0.85, **settings),
        HistGradientBoostingRegressor(max_iter=150, learning_rate=0.075, early_stopping=False, random_state=42),
    ]
    models = []
    numeric = [column for column in FEATURES if column != "station"]
    for estimator in estimators:
        preprocessor = ColumnTransformer([
            ("station", OneHotEncoder(handle_unknown="ignore", sparse_output=False, dtype=np.float32), ["station"]),
            ("numeric", "passthrough", numeric),
        ])
        model = make_pipeline(preprocessor, estimator)
        model.fit(data[FEATURES], data["target"])
        models.append(model)
    return models


def train_models(data, trees):
    times = data["source_datetime"].sort_values().unique()
    boundaries = [times[int(len(times) * fraction)] for fraction in (0.50, 0.68, 0.85)]
    predictions, targets = [], []
    for start, end in zip(boundaries, [*boundaries[1:], data["target_time"].max() + pd.Timedelta(hours=1)]):
        fold_train = data.loc[data["target_time"] < start]
        fold_valid = data.loc[(data["source_datetime"] >= start) & (data["target_time"] < end)]
        base = fit_base(fold_train, trees)
        predictions.append(np.column_stack([model.predict(fold_valid[FEATURES]) for model in base]))
        targets.append(fold_valid["target"].to_numpy())
        del base
        print(f"Stacking fold {start.date()} — {len(fold_valid):,} rows", flush=True)
    meta = Ridge(alpha=1.0).fit(np.vstack(predictions), np.concatenate(targets))
    base = fit_base(data, trees)
    return {
        "random_forest": base[0],
        "voting": Ensemble(base),
        "stacking": Ensemble(base, meta),
    }


def score(actual, predicted):
    return {
        "count": len(actual),
        "mae": float(mean_absolute_error(actual, predicted)),
        "rmse": float(mean_squared_error(actual, predicted) ** 0.5),
        "r2": float(r2_score(actual, predicted)),
    }


def evaluate(models, data):
    predictions = {"baseline_lag_1": data["pm25_lag_1"].to_numpy()}
    for name, model in models.items():
        predictions[name] = np.maximum(model.predict(data[FEATURES]), 0)
    return {
        name: {
            "overall": score(data["target"], prediction),
            "stations": {
                station: score(rows["target"], rows["prediction"])
                for station, rows in data.assign(prediction=prediction).groupby("station")
            },
        }
        for name, prediction in predictions.items()
    }


def run(archive, artifacts, trees):
    data, audit = prepare(archive)
    train = data.loc[data["target_time"] < TRAIN_END]
    valid = data.loc[(data["source_datetime"] >= TRAIN_END) & (data["target_time"] < VALID_END)]
    test = data.loc[(data["source_datetime"] >= VALID_END) & (data["target_time"] < TEST_END)]
    print(f"Train {len(train):,}, validation {len(valid):,}, test {len(test):,}", flush=True)
    with threadpool_limits(limits=4):
        candidates = train_models(train, trees)
        validation = evaluate(candidates, valid)
        best = min(candidates, key=lambda name: validation[name]["overall"]["rmse"])
        del candidates
        print(f"Selected {best}", flush=True)
        models = train_models(data.loc[data["target_time"] < VALID_END], trees)
        test_metrics = evaluate(models, test)
    artifacts.mkdir(parents=True, exist_ok=True)
    for name, model in models.items():
        joblib.dump(model, artifacts / f"{name}.joblib", compress=3)
    metadata = {
        "version": "beijing-h1-v1",
        "selected_model": best,
        "horizon_hours": 1,
        "features": FEATURES,
        "python": platform.python_version(),
        "scikit_learn": sklearn.__version__,
        "trees": trees,
        "ranges": {"train_end_exclusive": str(TRAIN_END), "validation_end_exclusive": str(VALID_END),
                   "test_end_exclusive": str(TEST_END)},
        "counts": {"train": len(train), "validation": len(valid), "test": len(test)},
        "cleaning": audit,
        "validation": validation,
        "test": test_metrics,
    }
    (artifacts / "metrics.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(pd.DataFrame({name: values["overall"] for name, values in test_metrics.items()}).T)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, default=Path("beijing-uci.zip"))
    parser.add_argument("--artifacts", type=Path, default=Path("artifacts"))
    parser.add_argument("--trees", type=int, default=36)
    args = parser.parse_args()
    run(args.archive, args.artifacts, args.trees)
