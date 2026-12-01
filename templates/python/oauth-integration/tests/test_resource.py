import re

from conftest import FAKE_ACCESS_TOKEN

EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
BOOKING = {
    "summary": "Product demo",
    "start": "2026-12-02T15:00:00+05:30",
    "end": "2026-12-02T15:30:00+05:30",
    "attendees": ["lead@example.com"],
    "idempotency_key": "lead-123-demo",
}


def test_list_events(invoke, fake_http):
    route = fake_http.get(
        EVENTS,
        json={
            "items": [
                {
                    "id": "e1",
                    "summary": "Standup",
                    "start": {"dateTime": "2026-12-02T09:00:00+05:30"},
                    "end": {"dateTime": "2026-12-02T09:15:00+05:30"},
                    "attendees": [{"email": "a@example.com"}],
                },
                {"id": "e2", "status": "cancelled", "start": {}, "end": {}},
            ]
        },
    )
    out = invoke(
        "list_events", {"time_min": "2026-12-02T00:00:00+05:30", "time_max": "2026-12-03T00:00:00+05:30"}
    ).assert_ok()
    assert [e["id"] for e in out["events"]] == ["e1"]
    assert out["events"][0]["attendees"] == ["a@example.com"]
    request = route.calls[0]
    assert request.headers["authorization"] == f"Bearer {FAKE_ACCESS_TOKEN}"
    assert request.url.params["singleEvents"] == "true"


def test_create_event_is_idempotent(invoke, fake_http):
    created = fake_http.post(
        re.compile(r"/calendars/primary/events\?"),
        status=200,
        json={"htmlLink": "https://calendar.google.com/e/1"},
        times=1,
    )
    fake_http.post(re.compile(r"/calendars/primary/events\?"), status=409, json={"error": {"code": 409}})
    fake_http.get(
        re.compile(r"/calendars/primary/events/[0-9a-f]{40}$"), json={"htmlLink": "https://calendar.google.com/e/1"}
    )

    first = invoke("create_event", BOOKING).assert_ok()
    second = invoke("create_event", BOOKING).assert_ok()

    assert first["created"] is True and second["created"] is False
    assert first["event_id"] == second["event_id"]
    sent = fake_http.json_body(created.calls[0])
    assert sent["id"] == first["event_id"]
    assert sent["attendees"] == [{"email": "lead@example.com"}]


def test_custom_calendar_id_is_url_encoded(invoke, fake_http):
    fake_http.get("https://www.googleapis.com/calendar/v3/calendars/team%40example.com/events", json={"items": []})
    invoke(
        "list_events",
        {"time_min": "2026-12-02T00:00:00Z", "time_max": "2026-12-03T00:00:00Z"},
        config={"calendar_id": "team@example.com"},
    ).assert_ok()


def test_expired_token_is_unauthorized(invoke, fake_http):
    fake_http.get(EVENTS, status=401, json={"error": "invalid_credentials"})
    result = invoke("list_events", {"time_min": "2026-12-02T00:00:00Z", "time_max": "2026-12-03T00:00:00Z"})
    result.assert_error("UNAUTHORIZED")
    assert FAKE_ACCESS_TOKEN not in str(result.raw)


def test_window_must_be_ordered(invoke):
    invoke("list_events", {"time_min": "2026-12-03T00:00:00Z", "time_max": "2026-12-02T00:00:00Z"}).assert_error(
        "INVALID_INPUT"
    )


def test_times_need_an_offset(invoke):
    invoke("create_event", {**BOOKING, "start": "2026-12-02T15:00:00"}).assert_error("INVALID_INPUT")


def test_booking_needs_calendar_write(invoke):
    invoke("create_event", BOOKING, permissions=["calendar.read", "internet.read"]).assert_error("PERMISSION_DENIED")


def test_without_oauth_connection(invoke):
    invoke(
        "list_events",
        {"time_min": "2026-12-02T00:00:00Z", "time_max": "2026-12-03T00:00:00Z"},
        secrets={"oauth_access_token": ""},
    ).assert_error("CONFIG_MISSING")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
