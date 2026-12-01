"""{{resource_name}}: calls the public Open-Meteo API through ctx.fetch (network.allow enforced)."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, Resource, UpstreamError

resource = Resource()

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"


class GeocodeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=2, max_length=100, description="Place name, e.g. Mumbai.")
    limit: int = Field(default=5, ge=1, le=10, description="Maximum number of places.")
    language: str = Field(default="en", pattern=r"^[a-z]{2}$", description="Language of the place names.")


class Place(BaseModel):
    name: str
    country: str | None = None
    region: str | None = None
    latitude: float
    longitude: float
    timezone: str | None = None


class GeocodeOutput(BaseModel):
    places: list[Place]


class ForecastInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    days: int = Field(default=3, ge=1, le=7, description="Number of forecast days.")


class DailyForecast(BaseModel):
    date: str
    max_temperature: float | None
    min_temperature: float | None
    precipitation_mm: float | None


class ForecastOutput(BaseModel):
    timezone: str
    unit: str
    current_temperature: float | None
    daily: list[DailyForecast]


@resource.action("geocode")
async def geocode(input: GeocodeInput, ctx: ActionContext) -> GeocodeOutput:
    resp = await ctx.fetch(
        GEOCODE_URL,
        params={"name": input.name, "count": input.limit, "language": input.language, "format": "json"},
    )
    results: list[dict[str, Any]] = resp.json().get("results") or []
    places = [
        Place(
            name=r["name"],
            country=r.get("country"),
            region=r.get("admin1"),
            latitude=r["latitude"],
            longitude=r["longitude"],
            timezone=r.get("timezone"),
        )
        for r in results
    ]
    ctx.logger.info("geocoded", query=input.name, matches=len(places))
    return GeocodeOutput(places=places)


@resource.action("get_forecast")
async def get_forecast(input: ForecastInput, ctx: ActionContext) -> ForecastOutput:
    unit = ctx.config.get("temperature_unit", "celsius")
    if unit not in ("celsius", "fahrenheit"):
        unit = "celsius"
    resp = await ctx.fetch(
        FORECAST_URL,
        params={
            "latitude": input.latitude,
            "longitude": input.longitude,
            "current": "temperature_2m",
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum",
            "forecast_days": input.days,
            "timezone": "auto",
            "temperature_unit": unit,
        },
    )
    data = resp.json()
    daily = data.get("daily")
    if not isinstance(daily, dict) or "time" not in daily:
        raise UpstreamError("Open-Meteo returned no daily forecast", retryable=False)
    rows = [
        DailyForecast(
            date=day,
            max_temperature=daily.get("temperature_2m_max", [None] * len(daily["time"]))[i],
            min_temperature=daily.get("temperature_2m_min", [None] * len(daily["time"]))[i],
            precipitation_mm=daily.get("precipitation_sum", [None] * len(daily["time"]))[i],
        )
        for i, day in enumerate(daily["time"])
    ]
    return ForecastOutput(
        timezone=data.get("timezone", "UTC"),
        unit=unit,
        current_temperature=(data.get("current") or {}).get("temperature_2m"),
        daily=rows,
    )
