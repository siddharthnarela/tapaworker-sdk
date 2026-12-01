"""Freshdesk helpdesk: a REST integration authenticated with an API key.

Patterns shown here:
* the credential is a `secret: true` configuration entry, read with ctx.secrets.require() and never logged;
* the per-customer host is built from validated configuration, so a bad value cannot redirect requests;
* every request goes through ctx.fetch, which only reaches *.freshdesk.com (network.allow);
* HTTP failures become standard error codes (UNAUTHORIZED, RATE_LIMITED, UPSTREAM_ERROR...).
"""

from __future__ import annotations

import base64
import re
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field
from tapaworker import (
    ActionContext,
    ConfigMissingError,
    InvalidInputError,
    RateLimitedError,
    Resource,
    raise_for_status,
)

resource = Resource()

_SUBDOMAIN = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
_STATUS = {2: "open", 3: "pending", 4: "resolved", 5: "closed"}


class FindContactInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(max_length=254)


class FindContactOutput(BaseModel):
    found: bool
    contact_id: int | None
    name: str | None
    company_id: int | None


class CreateTicketInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(max_length=254)
    subject: str = Field(min_length=3, max_length=255)
    description: str = Field(min_length=1, max_length=20_000)
    priority: int | None = Field(default=None, ge=1, le=4)


class CreateTicketOutput(BaseModel):
    ticket_id: int
    url: str
    status: str


def _base_url(ctx: ActionContext) -> str:
    domain = str(ctx.config.require("freshdesk_domain")).strip().lower()
    domain = domain.removesuffix(".freshdesk.com")
    if not _SUBDOMAIN.match(domain):
        raise ConfigMissingError("freshdesk_domain must be your Freshdesk subdomain, for example 'acme'")
    return f"https://{domain}.freshdesk.com/api/v2"


def _headers(ctx: ActionContext) -> dict[str, str]:
    # Freshdesk uses HTTP basic auth with the API key as the user name and any password.
    token = base64.b64encode(f"{ctx.secrets.require('freshdesk_api_key')}:X".encode()).decode()
    return {"authorization": f"Basic {token}", "accept": "application/json"}


def _check(resp: httpx.Response) -> None:
    if resp.status_code == 429:
        raise RateLimitedError("Freshdesk rate limit reached", details={"retry_after": resp.headers.get("retry-after")})
    if resp.status_code == 400:
        errors: Any = resp.json().get("errors", []) if "json" in resp.headers.get("content-type", "") else []
        raise InvalidInputError("Freshdesk rejected the request", details={"errors": errors})
    raise_for_status(resp)


@resource.action("find_contact")
async def find_contact(input: FindContactInput, ctx: ActionContext) -> FindContactOutput:
    resp = await ctx.fetch(
        f"{_base_url(ctx)}/contacts",
        params={"email": input.email.lower()},
        headers=_headers(ctx),
        raise_for_status=False,
    )
    _check(resp)
    contacts = resp.json()
    if not contacts:
        return FindContactOutput(found=False, contact_id=None, name=None, company_id=None)
    c = contacts[0]
    return FindContactOutput(found=True, contact_id=c["id"], name=c.get("name"), company_id=c.get("company_id"))


@resource.action("create_ticket")
async def create_ticket(input: CreateTicketInput, ctx: ActionContext) -> CreateTicketOutput:
    base = _base_url(ctx)
    payload = {
        "email": input.email.lower(),
        "subject": input.subject,
        "description": input.description,
        "priority": input.priority or int(ctx.config.get("default_priority", 2)),
        "status": 2,
        "source": 2,  # portal
    }
    resp = await ctx.fetch(
        f"{base}/tickets", method="POST", json=payload, headers=_headers(ctx), raise_for_status=False
    )
    _check(resp)
    t = resp.json()
    ctx.logger.info("ticket created", ticket_id=t["id"])
    return CreateTicketOutput(
        ticket_id=t["id"],
        url=f"{base.removesuffix('/api/v2')}/a/tickets/{t['id']}",
        status=_STATUS.get(t.get("status", 2), "open"),
    )
