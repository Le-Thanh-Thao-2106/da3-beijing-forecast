import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path


class Store:
    def __init__(self, url, sqlite_path):
        self.url = url
        self.sqlite_path = sqlite_path

    @contextmanager
    def connection(self):
        if self.url:
            import psycopg
            from psycopg.rows import dict_row

            with psycopg.connect(self.url, row_factory=dict_row, connect_timeout=8) as connection:
                yield connection
        else:
            connection = sqlite3.connect(self.sqlite_path)
            connection.row_factory = sqlite3.Row
            try:
                with connection:
                    connection.execute("PRAGMA foreign_keys = ON")
                    yield connection
            finally:
                connection.close()

    def sql(self, statement):
        return statement.replace("?", "%s") if self.url else statement

    def initialize(self):
        schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
        with self.connection() as connection:
            if not self.url:
                connection.execute("PRAGMA journal_mode = WAL")
            for statement in schema.split(";"):
                if statement.strip():
                    connection.execute(statement)

    def checkpoint(self, session):
        with self.connection() as connection:
            row = connection.execute(self.sql("""
                SELECT MAX(sequence) AS sequence FROM replay_event WHERE session_id = ?
            """), (session,)).fetchone()
        return row["sequence"]

    def write_event(self, event, predict, since):
        session, seq, cycle, time = (
            event.session_id, event.sequence, event.cycle, event.source_datetime.isoformat(),
        )
        with self.connection() as connection:
            result = connection.execute(self.sql("""
                INSERT INTO replay_event VALUES (?, ?, ?, ?)
                ON CONFLICT (session_id, sequence) DO NOTHING
            """), (session, seq, cycle, time))
            if not result.rowcount:
                return False
            cursor = connection.cursor()
            cursor.executemany(self.sql("""
                INSERT INTO observation VALUES (?, ?, ?, ?, ?, ?, ?)
            """), [
                (session, seq, cycle, row.station, time, row.pm25, row.model_dump_json())
                for row in event.observations
            ])
            rows = connection.execute(self.sql("""
                SELECT source_time, payload
                FROM observation WHERE session_id = ? AND cycle = ?
                AND source_time >= ? AND source_time <= ? AND sequence <= ?
                ORDER BY sequence
            """), (session, cycle, since, time, seq)).fetchall()
            forecasts = predict(rows, event)
            cursor.executemany(self.sql("""
                INSERT INTO forecast VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """), [
                (session, seq, cycle, item["station"], time, item["target_time"],
                 item["predicted"], item["model_version"])
                for item in forecasts
            ])
        return True

    def latest_event(self, session):
        with self.connection() as connection:
            row = connection.execute(self.sql("""
                SELECT * FROM replay_event WHERE session_id = ?
                ORDER BY sequence DESC LIMIT 1
            """), (session,)).fetchone()
        return dict(row) if row else None

    def observations(self, session, sequence):
        with self.connection() as connection:
            rows = connection.execute(self.sql("""
                SELECT * FROM observation WHERE session_id = ? AND sequence = ?
                ORDER BY station
            """), (session, sequence)).fetchall()
        return [
            {**json.loads(row["payload"]), "source_datetime": row["source_time"]}
            for row in rows
        ]

    def forecasts(self, session, sequence, version):
        with self.connection() as connection:
            rows = connection.execute(self.sql("""
                SELECT * FROM forecast WHERE session_id = ? AND sequence = ? AND model_version = ?
                ORDER BY station
            """), (session, sequence, version)).fetchall()
        return [dict(row) for row in rows]

    def history(self, session, cycle, station, version, limit):
        with self.connection() as connection:
            rows = connection.execute(self.sql("""
                SELECT obs.source_time, obs.pm25 AS observed, f.target_time,
                       f.predicted, actual.pm25 AS actual_for_forecast
                FROM observation AS obs
                LEFT JOIN forecast AS f
                  ON f.session_id = obs.session_id AND f.sequence = obs.sequence
                  AND f.station = obs.station AND f.model_version = ?
                LEFT JOIN observation AS actual
                  ON actual.session_id = f.session_id AND actual.cycle = f.cycle
                  AND actual.station = f.station AND actual.source_time = f.target_time
                WHERE obs.session_id = ? AND obs.cycle = ? AND obs.station = ?
                ORDER BY obs.sequence DESC LIMIT ?
            """), (version, session, cycle, station, limit)).fetchall()
        return [dict(row) for row in reversed(rows)]
