"""{{resource_name}}: Google Calendar over OAuth 2.0.

The platform runs the OAuth flow, refreshes tokens and injects the current access token as the secret
`oauth_access_token`. The resource never sees a refresh token or client secret.
"""

from __future__ import annotations

import hashlib
from datetime import datetime
from typing import Any
from urllib.parse import quote

from pydantic import AwareDatetime, BaseModel, ConfigDict, EmailStr, Field, model_validator
from tapaworker import ActionContext, Resource, raise_for_status

resource = Resource()

API = "https://www.googleapis.com/calendar/v3"


class ListEventsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    time_min: AwareDatetime = Field(description="Start of the window (ISO 8601 with offset).")
    time_max: AwareDatetime = Field(description="End of the window (ISO 8601 with offset).")
    limit: int = Field(default=20, ge=1, le=100)

    @model_validator(mode="after")
    def _window(self) -> ListEventsInput:
        if self.time_max <= self.time_min:
            raise ValueError("time_max must be after time_min")
        return self


class Event(BaseModel):
    id: str
    summary: str
    start: str
    end: str
    url: str | None
    attendees: list[str]


class ListEventsOutput(BaseModel):
    events: list[Event]


class CreateEventInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    summary: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    start: AwareDatetime
    end: AwareDatetime
    attendees: list[EmailStr] = Field(default_factory=list, max_length=20)
    idempotency_key: str = Field(
        min_length=6, max_length=200, description="Same key = same booking; retries never duplicate."
    )

    @model_validator(mode="after")
    def _order(self) -> CreateEventInput:
        if self.end <= self.start:
            raise ValueError("end must be after start")
        return self


class CreateEventOutput(BaseModel):
    event_id: str
    url: str | None
    created: bool = Field(description="False when the event already existed for this idempotency_key.")


def _headers(ctx: ActionContext) -> dict[str, str]:
    return {"authorization": f"Bearer {ctx.secrets.require('oauth_access_token')}"}


def _events_url(ctx: ActionContext) -> str:
    return f"{API}/calendars/{quote(str(ctx.config.get('calendar_id', 'primary')), safe='')}/events"


def _when(value: dict[str, Any]) -> str:
    return str(value.get("dateTime") or value.get("date") or "")


def _event(raw: dict[str, Any]) -> Event:
    return Event(
        id=raw["id"],
        summary=raw.get("summary", "(no title)"),
        start=_when(raw.get("start") or {}),
        end=_when(raw.get("end") or {}),
        url=raw.get("htmlLink"),
        attendees=[a["email"] for a in raw.get("attendees") or [] if "email" in a],
    )


def event_id_for(key: str) -> str:
    """Google accepts client-chosen ids in base32hex (0-9, a-v); a hex digest qualifies."""
    return hashlib.sha256(key.encode()).hexdigest()[:40]


@resource.action("list_events")
async def list_events(input: ListEventsInput, ctx: ActionContext) -> ListEventsOutput:
    resp = await ctx.fetch(
        _events_url(ctx),
        params={
            "timeMin": input.time_min.isoformat(),
            "timeMax": input.time_max.isoformat(),
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": input.limit,
        },
        headers=_headers(ctx),
    )
    return ListEventsOutput(
        events=[_event(e) for e in resp.json().get("items") or [] if e.get("status") != "cancelled"]
    )


def _iso(dt: datetime) -> str:
    return dt.isoformat()


@resource.action("create_event")
async def create_event(input: CreateEventInput, ctx: ActionContext) -> CreateEventOutput:
    event_id = event_id_for(f"{ctx.workspace_id}:{input.idempotency_key}")
    body = {
        "id": event_id,
        "summary": input.summary,
        "description": input.description,
        "start": {"dateTime": _iso(input.start)},
        "end": {"dateTime": _iso(input.end)},
        "attendees": [{"email": str(a)} for a in input.attendees],
    }
    resp = await ctx.fetch(
        _events_url(ctx),
        method="POST",
        params={"sendUpdates": "all"},
        json=body,
        headers=_headers(ctx),
        raise_for_status=False,
    )
    if resp.status_code == 409:  # already created by an earlier attempt with the same key
        existing = await ctx.fetch(f"{_events_url(ctx)}/{event_id}", headers=_headers(ctx))
        ctx.logger.info("event already existed", event_id=event_id)
        return CreateEventOutput(event_id=event_id, url=existing.json().get("htmlLink"), created=False)
    raise_for_status(resp)
    ctx.logger.info("event created", event_id=event_id)
    return CreateEventOutput(event_id=event_id, url=resp.json().get("htmlLink"), created=True)
