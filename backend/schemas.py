from datetime import datetime
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator

BEIJING = ZoneInfo("Asia/Shanghai")


class Observation(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)

    station: str = Field(min_length=1, max_length=100)
    pm25: float | None = Field(default=None, ge=0)


class Event(BaseModel):
    session_id: str
    sequence: int = Field(ge=0)
    cycle: int = Field(ge=0)
    source_datetime: datetime
    observations: list[Observation]

    @field_validator("source_datetime")
    @classmethod
    def beijing_hour(cls, time):
        localized = time.replace(tzinfo=BEIJING) if time.tzinfo is None else time.astimezone(BEIJING)
        if localized.minute or localized.second or localized.microsecond:
            raise ValueError("source_datetime must align with an hour")
        return localized

    @field_validator("observations")
    @classmethod
    def distinct_stations(cls, rows):
        if len({row.station for row in rows}) != len(rows):
            raise ValueError("Duplicate stations in event")
        return rows
