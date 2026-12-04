import argparse
import io
import urllib.request
import zipfile
from pathlib import Path

import pandas as pd

from backend.features import FEATURES, MEASUREMENTS, hourly_features

URL = "https://archive.ics.uci.edu/static/public/501/beijing+multi+site+air+quality+data.zip"
RENAME = dict(zip(
    ("PM2.5", "PM10", "SO2", "NO2", "CO", "O3", "TEMP", "PRES", "DEWP", "RAIN", "WSPM"),
    MEASUREMENTS,
))


def station_files(archive):
    with zipfile.ZipFile(archive) as source:
        for name in source.namelist():
            if Path(name).name.startswith("PRSA_Data_") and name.endswith(".csv"):
                yield pd.read_csv(io.BytesIO(source.read(name)), low_memory=False)
            if Path(name).name.startswith("PRSA2017_Data_") and name.endswith(".zip"):
                yield from station_files(io.BytesIO(source.read(name)))


def prepare_by_station(archive):
    for raw in station_files(archive):
        data = raw.rename(columns=RENAME)
        for column in ("year", "month", "day", "hour"):
            data[column] = pd.to_numeric(data[column], errors="coerce")
        data["source_datetime"] = pd.to_datetime(
            data[["year", "month", "day", "hour"]], errors="coerce",
        )
        station = str(data["station"].mode().iloc[0])
        rows = data.loc[
            data["source_datetime"].notna() & data["station"].eq(station)
        ].drop_duplicates("source_datetime", keep=False)
        features = hourly_features(rows)
        # A synthetic hour on the time axis may supply lags, but is not an origin.
        actual_origin = features["source_datetime"].isin(rows["source_datetime"])
        valid_features = features[list(FEATURES)].notna().all(axis=1)
        valid_target = features["target"].notna()
        selected = features.loc[actual_origin & valid_features & valid_target].copy()
        yield selected, {
            "station": station,
            "raw_rows": len(raw),
            "invalid_metadata_or_duplicate": len(raw) - len(rows),
            "missing_required_features": int((actual_origin & ~valid_features).sum()),
            "missing_next_pm25_with_valid_features": int((actual_origin & valid_features & ~valid_target).sum()),
            "eligible_rows": len(selected),
            "missing_or_invalid_numeric_cells": {
                column: int((~pd.to_numeric(rows[column], errors="coerce").map(
                    lambda value: pd.notna(value) and abs(value) != float("inf")
                    and (column in {"temperature", "dew_point"} or value >= 0)
                )).sum())
                for column in MEASUREMENTS
            },
        }


def prepare(archive):
    frames, audit = zip(*prepare_by_station(archive), strict=True)
    if len(audit) != 12 or len({row["station"] for row in audit}) != 12:
        raise ValueError("Expected 12 distinct Beijing stations in the UCI archive")
    return pd.concat(frames, ignore_index=True).sort_values("source_datetime"), audit


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, default=Path("beijing-uci.zip"))
    args = parser.parse_args()
    if not args.archive.exists():
        urllib.request.urlretrieve(URL, args.archive)
    frame, decisions = prepare(args.archive)
    print(pd.DataFrame(decisions).drop(columns="missing_or_invalid_numeric_cells").to_string(index=False))
    print(f"{len(frame):,} eligible hourly samples")
