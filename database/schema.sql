CREATE TABLE IF NOT EXISTS replay_event (
    session_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,
    cycle INTEGER NOT NULL,
    source_time TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence)
);
CREATE TABLE IF NOT EXISTS observation (
    session_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,
    cycle INTEGER NOT NULL,
    station TEXT NOT NULL,
    source_time TEXT NOT NULL,
    pm25 DOUBLE PRECISION,
    payload TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence, station),
    FOREIGN KEY (session_id, sequence) REFERENCES replay_event(session_id, sequence)
);
CREATE INDEX IF NOT EXISTS observation_lookup
ON observation (session_id, cycle, station, source_time);
CREATE TABLE IF NOT EXISTS forecast (
    session_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,
    cycle INTEGER NOT NULL,
    station TEXT NOT NULL,
    origin_time TEXT NOT NULL,
    target_time TEXT NOT NULL,
    predicted DOUBLE PRECISION NOT NULL,
    model_version TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence, station, model_version),
    FOREIGN KEY (session_id, sequence, station) REFERENCES observation(session_id, sequence, station)
);
CREATE INDEX IF NOT EXISTS forecast_lookup
ON forecast (session_id, cycle, station, sequence);
CREATE TABLE IF NOT EXISTS login_attempt (
    state_hash TEXT PRIMARY KEY,
    verifier TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_session (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS da3_activity (
    event_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    activity_session TEXT NOT NULL,
    action TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS da3_activity_date ON da3_activity (recorded_at, event_id);
CREATE TABLE IF NOT EXISTS da3_activity_mirrored (
    event_id TEXT PRIMARY KEY REFERENCES da3_activity(event_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS da3_activity_owner_date ON da3_activity (account_id, recorded_at, event_id);
