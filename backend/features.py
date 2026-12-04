import numpy as np
import pandas as pd

MEASUREMENTS = (
    "pm25", "pm10", "so2", "no2", "co", "o3", "temperature",
    "pressure", "dew_point", "rain", "wind_speed",
)
NONNEGATIVE = set(MEASUREMENTS) - {"temperature", "dew_point"}
LAGS = (1, 2, 3, 6, 12, 24)
WINDOWS = (3, 6, 12, 24)
FILL_HOURS = 2
LOOKBACK = max(LAGS) + FILL_HOURS + 1
FEATURES = [
    "station", *MEASUREMENTS, "hour_sin", "hour_cos", "dow_sin", "dow_cos",
    "month_sin", "month_cos", *(f"pm25_lag_{lag}" for lag in LAGS),
    *(f"pm25_roll_{stat}_{window}" for window in WINDOWS for stat in ("mean", "std")),
]


def hourly_features(rows: pd.DataFrame) -> pd.DataFrame:
    """Build features for one station with Beijing-local hourly timestamps."""
    station = rows["station"].iloc[0]
    hourly = rows.set_index("source_datetime").sort_index().asfreq("h")
    measurements = hourly.reindex(columns=MEASUREMENTS).apply(pd.to_numeric, errors="coerce")
    measurements = measurements.replace([np.inf, -np.inf], np.nan)
    for column in NONNEGATIVE:
        measurements[column] = measurements[column].where(measurements[column] >= 0)
    frame = measurements.ffill(limit=FILL_HOURS)
    frame["station"] = station
    for name, clock, period in (
        ("hour", frame.index.hour, 24),
        ("dow", frame.index.day_of_week, 7),
        ("month", frame.index.month - 1, 12),
    ):
        frame[f"{name}_sin"] = np.sin(2 * np.pi * clock / period)
        frame[f"{name}_cos"] = np.cos(2 * np.pi * clock / period)
    for lag in LAGS:
        frame[f"pm25_lag_{lag}"] = frame["pm25"].shift(lag)
    for window in WINDOWS:
        past = frame["pm25"].shift(1).rolling(window)
        frame[f"pm25_roll_mean_{window}"] = past.mean()
        frame[f"pm25_roll_std_{window}"] = past.std()
    frame["observed_pm25"] = measurements["pm25"]
    frame["target"] = measurements["pm25"].shift(-1)
    frame["target_time"] = frame.index + pd.Timedelta(hours=1)
    frame = frame.astype({column: "float32" for column in FEATURES if column != "station"})
    return frame.reset_index()
