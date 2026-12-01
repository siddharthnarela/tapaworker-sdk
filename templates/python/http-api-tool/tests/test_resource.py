import re

import pytest

GEOCODE = re.compile(r"^https://geocoding-api\.open-meteo\.com/v1/search")
FORECAST = re.compile(r"^https://api\.open-meteo\.com/v1/forecast")

FORECAST_BODY = {
    "timezone": "Asia/Kolkata",
    "current": {"temperature_2m": 30.4},
    "daily": {
        "time": ["2026-12-01", "2026-12-02"],
        "temperature_2m_max": [33.1, 32.8],
        "temperature_2m_min": [24.0, 23.6],
        "precipitation_sum": [0.0, 1.2],
    },
}


def test_geocode_maps_results(invoke, fake_http):
    route = fake_http.get(
        GEOCODE,
        json={
            "results": [
                {
                    "name": "Mumbai",
                    "country": "India",
                    "admin1": "Maharashtra",
                    "latitude": 19.07,
                    "longitude": 72.88,
                    "timezone": "Asia/Kolkata",
                }
            ]
        },
    )
    out = invoke("geocode", {"name": "Mumbai", "limit": 1}).assert_ok()
    assert out["places"][0] == {
        "name": "Mumbai",
        "country": "India",
        "region": "Maharashtra",
        "latitude": 19.07,
        "longitude": 72.88,
        "timezone": "Asia/Kolkata",
    }
    sent = route.calls[0]
    assert sent.url.params["name"] == "Mumbai"
    assert sent.url.params["count"] == "1"
    assert "x-tapaworker-trace-id" in sent.headers


def test_geocode_no_results(invoke, fake_http):
    fake_http.get(GEOCODE, json={"generationtime_ms": 0.2})
    assert invoke("geocode", {"name": "Nowhereville"}).assert_ok() == {"places": []}


def test_forecast(invoke, fake_http):
    fake_http.get(FORECAST, json=FORECAST_BODY)
    result = invoke("get_forecast", {"latitude": 19.07, "longitude": 72.88, "days": 2})
    out = result.assert_ok()
    assert out["unit"] == "celsius"
    assert out["current_temperature"] == 30.4
    assert out["daily"][1] == {
        "date": "2026-12-02",
        "max_temperature": 32.8,
        "min_temperature": 23.6,
        "precipitation_mm": 1.2,
    }
    assert result.usage["external_calls"] == 1


def test_forecast_uses_configured_unit(invoke, fake_http):
    route = fake_http.get(FORECAST, json=FORECAST_BODY)
    out = invoke("get_forecast", {"latitude": 0, "longitude": 0}, config={"temperature_unit": "fahrenheit"}).assert_ok()
    assert out["unit"] == "fahrenheit"
    assert route.calls[0].url.params["temperature_unit"] == "fahrenheit"


def test_upstream_5xx_is_retryable(invoke, fake_http):
    fake_http.get(FORECAST, status=503, text="maintenance")
    err = invoke("get_forecast", {"latitude": 0, "longitude": 0}).assert_error("UPSTREAM_ERROR")
    assert err["retryable"] is True


def test_rate_limit(invoke, fake_http):
    fake_http.get(GEOCODE, status=429, headers={"retry-after": "30"})
    err = invoke("geocode", {"name": "Pune"}).assert_error("RATE_LIMITED")
    assert err["details"]["retry_after"] == "30"


def test_invalid_coordinates(invoke):
    invoke("get_forecast", {"latitude": 123, "longitude": 0}).assert_error("INVALID_INPUT")


def test_denied_without_internet_permission(invoke):
    invoke("geocode", {"name": "Delhi"}, permissions=[]).assert_error("PERMISSION_DENIED")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()


@pytest.mark.tapaworker_live
def test_live_forecast(invoke):
    """Calls the real API: TAPAWORKER_LIVE=1 pytest -m tapaworker_live"""
    out = invoke("get_forecast", {"latitude": 19.07, "longitude": 72.88, "days": 1}).assert_ok()
    assert len(out["daily"]) == 1
