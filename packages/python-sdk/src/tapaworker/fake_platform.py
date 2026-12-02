"""An in-memory platform gateway for local development and tests.

Every op of spec/platform-gateway.schema.json on in-memory state, with the gateway's request rules (the schema),
limits (``approval_required``), safe mode, idempotent replay and connection checks (``CONFIG_MISSING``). The runner
builds one from ``tapaworker.mocks.json`` when ``env`` is ``local``; ``tapaworker_testing`` wraps it in FakeCRM,
FakeEmail and FakeCalendar views and a fake gateway server. Nothing here talks to the network.
"""

from __future__ import annotations

import copy
import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from typing import TYPE_CHECKING, Any

import jsonschema

from . import errors as E
from ._specdata import json_schema
from .platform import idempotency_key as _default_key
from .platform import platform_services

if TYPE_CHECKING:
    from .context import ActionContext

DEFAULT_PLATFORM_LIMITS: dict[str, dict[str, int]] = {
    "email.send": {"per_call": 20, "per_day": 200},
    "crm.write": {"per_call": 50, "per_day": 500},
}
HARD_MAX_ITEMS = 500

#: op -> (permission, counts, write, request definition)
GATEWAY_OPS: dict[str, tuple[str | None, str | None, bool, str]] = {
    "knowledge/search": ("knowledge.read", None, False, "KnowledgeSearchRequest"),
    "knowledge/documents": ("knowledge.write", None, True, "KnowledgeAddDocumentRequest"),
    "knowledge/documents/delete": ("knowledge.write", None, True, "KnowledgeDeleteDocumentRequest"),
    "crm/contacts/search": ("crm.read", None, False, "CrmContactSearchRequest"),
    "crm/contacts/get": ("crm.read", None, False, "CrmContactGetRequest"),
    "crm/contacts/upsert": ("crm.write", "records", True, "CrmContactUpsertRequest"),
    "crm/notes": ("crm.write", "records", True, "CrmNoteRequest"),
    "email/send": ("email.send", "recipients", True, "EmailSendRequest"),
    "calendar/availability": ("calendar.read", None, False, "CalendarAvailabilityRequest"),
    "calendar/bookings": ("calendar.write", None, True, "CalendarBookingRequest"),
    "calendar/bookings/cancel": ("calendar.write", None, True, "CalendarCancelRequest"),
    "resources/invoke": (None, None, False, "ResourceInvokeRequest"),
}

_validators: dict[str, jsonschema.Draft202012Validator] = {}


def request_errors(op: str, body: Any) -> list[dict[str, str]]:
    """Schema problems of a request body (spec/platform-gateway.schema.json), as [{path, message}]."""
    spec = GATEWAY_OPS.get(op)
    if spec is None:
        return []
    v = _validators.get(op)
    if v is None:
        schema = json_schema("platform-gateway.schema.json")
        v = jsonschema.Draft202012Validator({"$defs": schema["$defs"], "$ref": f"#/$defs/{spec[3]}"})
        _validators[op] = v
    out = []
    for err in sorted(v.iter_errors(body), key=lambda e: list(e.absolute_path)):
        out.append({"path": "".join(f"/{p}" for p in err.absolute_path) or "/", "message": err.message})
    return out[:20]


def _tokens(s: str) -> list[str]:
    return re.findall(r"\w+", s.lower())


def _digits(s: Any) -> str:
    return re.sub(r"\D", "", s or "")


@dataclass
class FakeCall:
    op: str
    body: dict[str, Any]
    idempotency_key: str | None
    outcome: str = "ok"
    replayed: bool = False


@dataclass
class FakePlatform:
    """The in-memory platform. ``await handle(op, body)`` runs one op exactly as the gateway would see it."""

    knowledge: list[dict[str, Any]] = field(default_factory=list)
    contacts: list[dict[str, Any]] = field(default_factory=list)
    slots: list[str] = field(default_factory=list)
    resources: dict[str, Any] = field(default_factory=dict)
    limits: dict[str, dict[str, int]] = field(default_factory=dict)
    approved: bool = False
    safe_mode: bool = False
    safe_domains: list[str] = field(default_factory=lambda: ["tapaworker.in"])
    connected: dict[str, bool] = field(default_factory=dict)
    validate: bool = True
    notes: list[dict[str, Any]] = field(default_factory=list)
    emails: list[dict[str, Any]] = field(default_factory=list)
    bookings: list[dict[str, Any]] = field(default_factory=list)
    calls: list[FakeCall] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=dict)
    _forced: dict[str, E.TapaworkerError] = field(default_factory=dict, repr=False)
    _replay: dict[tuple[str, str], dict[str, Any]] = field(default_factory=dict, repr=False)
    _seq: int = 0

    def __post_init__(self) -> None:
        self.knowledge = [
            {"id": d.get("id") or f"doc_{i + 1}", "added": False, **{k: v for k, v in d.items() if k != "id"}}
            for i, d in enumerate(self.knowledge)
        ]
        self.contacts = [
            {
                "email": None,
                "phone": None,
                "firstname": None,
                "lastname": None,
                "company": None,
                **c,
                "id": c.get("id") or f"c_{i + 1}",
            }
            for i, c in enumerate(self.contacts)
        ]

    @classmethod
    def from_mocks(cls, mocks: dict[str, Any]) -> FakePlatform:
        """Build from tapaworker.mocks.json content (see docs/testing.md)."""
        crm = mocks.get("crm") or {}
        cal = mocks.get("calendar") or {}
        email = mocks.get("email") or {}
        plat = mocks.get("platform") or {}
        return cls(
            knowledge=list(mocks.get("knowledge") or []),
            contacts=list(crm.get("contacts") or []),
            slots=list(cal.get("slots") or []),
            resources=dict(mocks.get("resources") or {}),
            limits=dict(plat.get("limits") or {}),
            approved=bool(plat.get("approved")),
            safe_mode=bool(email.get("safe_mode")),
            connected={
                "crm": crm.get("connected") is not False,
                "calendar": cal.get("connected") is not False,
                "email": email.get("connected") is not False,
            },
        )

    # ------------------------------------------------------------------ helpers
    def fail_next(
        self, op: str, code: str, message: str = "simulated failure", details: dict[str, Any] | None = None
    ) -> None:
        """Make every later call of `op` fail with this error (until clear_failures)."""
        self._forced[op] = E.error_for_code(code)(message, details=details)

    def clear_failures(self) -> None:
        self._forced.clear()

    def _id(self, prefix: str) -> str:
        self._seq += 1
        return f"{prefix}_{self._seq}"

    def _connected(self, service: str) -> None:
        if self.connected.get(service) is False:
            raise E.ConfigMissingError(f"no {service} is connected to this workspace", details={"service": service})

    def _limit(self, permission: str, count: int) -> None:
        lim = {**DEFAULT_PLATFORM_LIMITS[permission], **(self.limits.get(permission) or {})}
        used = self.usage.get(permission, 0)
        if self.approved:
            if count > HARD_MAX_ITEMS:
                raise E.InvalidInputError(
                    f"{count} is over the hard maximum of {HARD_MAX_ITEMS} per call",
                    details={"permission": permission, "limit": HARD_MAX_ITEMS, "requested": count},
                )
        elif count > lim["per_call"]:
            raise E.PermissionDeniedError(
                f"{count} is over the limit of {lim['per_call']} per call; the workspace owner must approve",
                details={
                    "reason": "approval_required",
                    "permission": permission,
                    "window": "call",
                    "limit": lim["per_call"],
                    "requested": count,
                },
            )
        elif used + count > lim["per_day"]:
            raise E.PermissionDeniedError(
                f"{used + count} is over the limit of {lim['per_day']} per day; the workspace owner must approve",
                details={
                    "reason": "approval_required",
                    "permission": permission,
                    "window": "day",
                    "limit": lim["per_day"],
                    "requested": used + count,
                },
            )
        self.usage[permission] = used + count

    # ------------------------------------------------------------------ the gateway
    async def handle(self, op: str, body: dict[str, Any], *, idempotency_key: str | None = None) -> dict[str, Any]:
        record = FakeCall(op, body, idempotency_key)
        self.calls.append(record)
        try:
            spec = GATEWAY_OPS.get(op)
            if spec is None:
                raise E.NotFoundError(f"unknown platform op {op}")
            replay_key = (op, idempotency_key) if spec[2] and idempotency_key else None
            if replay_key and replay_key in self._replay:
                record.replayed = True
                return copy.deepcopy(self._replay[replay_key])
            if op in self._forced:
                raise self._forced[op]
            if self.validate:
                problems = request_errors(op, body)
                if problems:
                    raise E.InvalidInputError(
                        f"invalid request for {op}: " + "; ".join(f"{p['path']} {p['message']}" for p in problems),
                        details={"errors": problems},
                    )
            data = await self._dispatch(op, body)
            if replay_key:
                self._replay[replay_key] = copy.deepcopy(data)
            return data
        except E.TapaworkerError as exc:
            record.outcome = exc.code
            raise

    async def _dispatch(self, op: str, b: dict[str, Any]) -> dict[str, Any]:
        if op == "knowledge/search":
            q = set(_tokens(str(b.get("query", ""))))
            filters = b.get("filters") or {}
            hits = []
            for d in self.knowledge:
                meta = d.get("metadata") or {}
                if any(meta.get(k) != v for k, v in filters.items()):
                    continue
                words = _tokens(f"{d.get('title') or ''} {d.get('text', '')}")
                matched = sum(1 for w in words if w in q)
                score = round(matched / math.sqrt(len(words)), 4) if words else 0.0
                if score > 0:
                    hits.append(
                        {
                            "id": d["id"],
                            "text": d.get("text", ""),
                            "score": score,
                            "title": d.get("title"),
                            "source": d.get("source"),
                            "metadata": meta,
                        }
                    )
            hits.sort(key=lambda h: h["score"], reverse=True)
            return {"results": hits[: int(b.get("limit") or 5)]}
        if op == "knowledge/documents":
            doc_id = self._id("doc")
            meta = {
                "mime": b.get("mime", "text/plain"),
                **({"source_ref": b["source_ref"]} if b.get("source_ref") else {}),
            }
            self.knowledge.append(
                {
                    "id": doc_id,
                    "title": b["title"],
                    "text": b["text"],
                    "source": b.get("source_ref"),
                    "metadata": meta,
                    "added": True,
                }
            )
            return {"document_id": doc_id, "status": "indexed"}
        if op == "knowledge/documents/delete":
            for i, d in enumerate(self.knowledge):
                if d["id"] == b["document_id"] and d.get("added"):
                    del self.knowledge[i]
                    return {"deleted": True}
            raise E.NotFoundError(f"no document {b['document_id']} added by this resource")
        if op == "crm/contacts/search":
            self._connected("crm")
            email = b["email"].lower() if b.get("email") else None
            phone = _digits(b.get("phone")) if b.get("phone") else None
            query = b["query"].lower() if b.get("query") else None
            out = []
            for c in self.contacts:
                if email is not None and (c.get("email") or "").lower() != email:
                    continue
                cp = _digits(c.get("phone"))
                if phone is not None and (not cp or not (cp.endswith(phone) or phone.endswith(cp))):
                    continue
                if query is not None:
                    hay = [
                        c.get("firstname"),
                        c.get("lastname"),
                        c.get("email"),
                        c.get("company"),
                        f"{c.get('firstname') or ''} {c.get('lastname') or ''}",
                    ]
                    if not any(query in (h or "").lower() for h in hay):
                        continue
                out.append(copy.deepcopy(c))
            return {"contacts": out[: int(b.get("limit") or 10)]}
        if op == "crm/contacts/get":
            self._connected("crm")
            for c in self.contacts:
                if c["id"] == b["id"]:
                    return {"contact": copy.deepcopy(c)}
            raise E.NotFoundError(f"no contact {b['id']}")
        if op == "crm/contacts/upsert":
            self._connected("crm")
            records = b.get("records") or []
            self._limit("crm.write", len(records))
            ids = []
            for r in records:
                match: dict[str, Any] | None = None
                if r.get("email"):
                    match = next(
                        (x for x in self.contacts if (x.get("email") or "").lower() == r["email"].lower()), None
                    )
                if match is None and r.get("phone"):
                    match = next(
                        (
                            x
                            for x in self.contacts
                            if _digits(x.get("phone")) and _digits(x.get("phone")) == _digits(r["phone"])
                        ),
                        None,
                    )
                if match is None:
                    match = {
                        "id": self._id("c"),
                        "email": None,
                        "phone": None,
                        "firstname": None,
                        "lastname": None,
                        "company": None,
                    }
                    self.contacts.append(match)
                if r.get("email"):
                    match["email"] = r["email"]
                if r.get("phone"):
                    match["phone"] = r["phone"]
                match.update(r.get("properties") or {})
                ids.append(match["id"])
            return {"ids": ids}
        if op == "crm/notes":
            self._connected("crm")
            if not any(c["id"] == b["contact_id"] for c in self.contacts):
                raise E.NotFoundError(f"no contact {b['contact_id']}")
            self._limit("crm.write", 1)
            note_id = self._id("n")
            self.notes.append({"note_id": note_id, "contact_id": b["contact_id"], "body": b["body"]})
            return {"note_id": note_id}
        if op == "email/send":
            self._connected("email")
            to, cc = list(b.get("to") or []), list(b.get("cc") or [])
            self._limit("email.send", len(to) + len(cc))
            safe = [d.lower() for d in self.safe_domains]
            sent = captured = 0
            ids = []
            for kind, addrs in (("to", to), ("cc", cc)):
                for addr in addrs:
                    is_captured = self.safe_mode and addr.rsplit("@", 1)[-1].lower() not in safe
                    mid = self._id("msg")
                    rec = {
                        "message_id": mid,
                        "to": addr,
                        "kind": kind,
                        "subject": b["subject"],
                        "text": b["text"],
                        "captured": is_captured,
                    }
                    for k in ("html", "reply_to"):
                        if b.get(k):
                            rec[k] = b[k]
                    self.emails.append(rec)
                    captured += int(is_captured)
                    sent += int(not is_captured)
                    ids.append(mid)
            return {"sent": sent, "captured": captured, "message_ids": ids}
        if op == "calendar/availability":
            self._connected("calendar")
            start, end = str(b["start_date"]), str(b["end_date"])
            try:
                days = (date.fromisoformat(end) - date.fromisoformat(start)).days
            except ValueError:
                days = -1
            if days < 0 or days > 14:
                raise E.InvalidInputError(
                    "end_date must be on or after start_date and at most 14 days later",
                    details={"errors": [{"path": "/end_date", "message": "range"}]},
                )
            booked = {x["start"] for x in self.bookings if not x["cancelled"]}
            return {"slots": sorted(s for s in self.slots if start <= s[:10] <= end and s not in booked)}
        if op == "calendar/bookings":
            self._connected("calendar")
            start = str(b["start"])
            if self.slots and start not in self.slots:
                raise E.InvalidInputError(
                    f"{start} is not an available slot",
                    details={"errors": [{"path": "/start", "message": "not an available slot"}]},
                )
            if any(x["start"] == start and not x["cancelled"] for x in self.bookings):
                raise E.InvalidInputError(
                    f"{start} is already booked", details={"errors": [{"path": "/start", "message": "already booked"}]}
                )
            uid = self._id("bk")
            booking: dict[str, Any] = {"uid": uid, "start": start, "attendee": b["attendee"], "cancelled": False}
            if b.get("notes"):
                booking["notes"] = b["notes"]
            self.bookings.append(booking)
            return {"uid": uid, "start": start}
        if op == "calendar/bookings/cancel":
            self._connected("calendar")
            for x in self.bookings:
                if x["uid"] == b["uid"]:
                    x["cancelled"] = True
                    if b.get("reason"):
                        x["cancel_reason"] = b["reason"]
                    return {"cancelled": True}
            raise E.NotFoundError(f"no booking {b['uid']}")
        if op == "resources/invoke":
            ref = str(b["ref"])
            rid = ref.split("@", 1)[0]
            mock = self.resources.get(f"{rid}#{b['action']}")
            if mock is None:
                raise E.NotFoundError(
                    f"no mock for {rid}#{b['action']}", details={"reason": "dependency_not_installed"}
                )
            if callable(mock):
                result = mock(b.get("input"))
                if hasattr(result, "__await__"):
                    result = await result
                return {"output": result}
            if isinstance(mock, dict) and isinstance(mock.get("error"), dict):
                err = mock["error"]
                code = err.get("code") if err.get("code") in E.ERROR_CODES else "INTERNAL"
                raise E.error_for_code(code)(
                    str(err.get("message", "failed")), retryable=err.get("retryable"), details=err.get("details")
                )
            return {"output": mock.get("output") if isinstance(mock, dict) else mock}
        raise E.NotFoundError(f"unknown platform op {op}")

    # ------------------------------------------------------------------ services
    async def call(
        self, op: str, body: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        """PlatformClient: run `op` in process (the SDK computes the same default key as over the network)."""
        key = idempotency_key or _default_key(
            task_id=context.task_id, trace_id=context.trace_id, invocation_id=context.invocation_id, op=op, body=body
        )
        return await self.handle(op, body, idempotency_key=key)

    def services(self) -> dict[str, Any]:
        """``{knowledge, resources, crm, email, calendar}`` over this fake, in process (for ``Services(**...)``)."""
        return platform_services(self)

    def activity(self) -> list[str]:
        """Human-readable lines describing what the fake did (the runner prints them in dev)."""
        lines = [
            f"email {'captured by safe mode' if e['captured'] else 'accepted (not really sent)'}: {e['kind']} {e['to']}, "
            f"subject {json.dumps(e['subject'])}"
            for e in self.emails
        ]
        lines += [
            f"{c.op}: {c.outcome}{' (idempotent replay)' if c.replayed else ''}"
            for c in self.calls
            if c.op != "email/send"
        ]
        return lines


ResourceMock = dict[str, Any] | Callable[[Any], Any]
