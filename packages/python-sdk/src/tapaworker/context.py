"""ActionContext: everything an action handler gets besides its input."""

from __future__ import annotations

import json
import sys
import time
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

from . import errors as E

if TYPE_CHECKING:
    import httpx

    from .http import Fetcher

REDACTED = "[REDACTED]"
MIN_SECRET_LENGTH = 4


class Redactor:
    """Replaces every known secret value with [REDACTED] (values shorter than 4 characters are ignored)."""

    def __init__(self, values: Iterable[str] = ()) -> None:
        self._values: list[str] = []
        for v in values:
            self.add(v)

    def add(self, value: object) -> None:
        if isinstance(value, str) and len(value) >= MIN_SECRET_LENGTH and value not in self._values:
            self._values.append(value)
            self._values.sort(key=len, reverse=True)

    def text(self, s: str) -> str:
        for v in self._values:
            if v in s:
                s = s.replace(v, REDACTED)
        return s

    def value(self, obj: Any) -> Any:
        """Redact strings anywhere inside a JSON-like value (dict keys included)."""
        if not self._values:
            return obj
        if isinstance(obj, str):
            return self.text(obj)
        if isinstance(obj, dict):
            return {self.text(k) if isinstance(k, str) else k: self.value(v) for k, v in obj.items()}
        if isinstance(obj, (list, tuple)):
            return [self.value(v) for v in obj]
        return obj


def _jsonable(value: Any) -> Any:
    try:
        return json.loads(json.dumps(value, default=str))
    except (TypeError, ValueError):
        return str(value)


def utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Logger:
    """Structured logger. Entries are returned in the response `logs` and mirrored to the sink (stderr in the runner)."""

    LEVELS = ("debug", "info", "warn", "error")

    def __init__(
        self,
        redactor: Redactor,
        sink: Callable[[dict[str, Any]], None] | None = None,
        *,
        bound: dict[str, Any] | None = None,
        entries: list[dict[str, Any]] | None = None,
    ) -> None:
        self._redactor = redactor
        self._sink = sink
        self._bound = bound or {}
        self.entries: list[dict[str, Any]] = entries if entries is not None else []

    def bind(self, **fields: Any) -> Logger:
        """A child logger that adds `fields` to every entry."""
        return Logger(self._redactor, self._sink, bound={**self._bound, **fields}, entries=self.entries)

    def log(self, level: str, message: str, **fields: Any) -> None:
        if level == "warning":
            level = "warn"
        if level not in self.LEVELS:
            raise ValueError(f"unknown log level {level!r}")
        entry: dict[str, Any] = {"level": level, "message": self._redactor.text(str(message)), "at": utc_now_iso()}
        merged = {**self._bound, **fields}
        if merged:
            entry["fields"] = self._redactor.value(_jsonable(merged))
        self.entries.append(entry)
        if self._sink is not None:
            self._sink(entry)

    def debug(self, message: str, **fields: Any) -> None:
        self.log("debug", message, **fields)

    def info(self, message: str, **fields: Any) -> None:
        self.log("info", message, **fields)

    def warn(self, message: str, **fields: Any) -> None:
        self.log("warn", message, **fields)

    warning = warn

    def error(self, message: str, **fields: Any) -> None:
        self.log("error", message, **fields)


def stderr_sink(entry: dict[str, Any]) -> None:
    sys.stderr.write(json.dumps(entry, ensure_ascii=False) + "\n")
    sys.stderr.flush()


class Config(Mapping[str, Any]):
    """Non-secret configuration: manifest defaults overlaid with the request's `config`."""

    def __init__(self, values: Mapping[str, Any]) -> None:
        self._values = dict(values)

    def __getitem__(self, key: str) -> Any:
        return self._values[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self._values)

    def __len__(self) -> int:
        return len(self._values)

    def get(self, key: str, default: Any = None) -> Any:
        return self._values.get(key, default)

    def require(self, key: str) -> Any:
        value = self._values.get(key)
        if value is None or value == "":
            raise E.ConfigMissingError(f"configuration value {key!r} is required", details={"key": key})
        return value

    def as_dict(self) -> dict[str, Any]:
        return dict(self._values)


class Secrets:
    """Secret values. Never iterable or printable; every value is registered for redaction."""

    def __init__(self, values: Mapping[str, str], redactor: Redactor) -> None:
        self._values = dict(values)
        for v in self._values.values():
            redactor.add(v)

    def get(self, key: str, default: str | None = None) -> str | None:
        value = self._values.get(key)
        return default if value in (None, "") else value

    def require(self, key: str) -> str:
        value = self._values.get(key)
        if not value:
            raise E.ConfigMissingError(f"secret {key!r} is required", details={"key": key})
        return value

    def __contains__(self, key: object) -> bool:
        return bool(self._values.get(key))  # type: ignore[call-overload]

    def keys(self) -> list[str]:
        return list(self._values)

    def __repr__(self) -> str:
        return f"Secrets(keys={sorted(self._values)})"


@dataclass(frozen=True)
class KnowledgeResult:
    id: str
    text: str
    score: float = 0.0
    source: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    title: str | None = None

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> KnowledgeResult:
        return cls(
            id=str(d.get("id", "")),
            text=str(d.get("text", "")),
            score=float(d.get("score") or 0.0),
            source=d.get("source"),
            metadata=dict(d.get("metadata") or {}),
            title=d.get("title"),
        )


@runtime_checkable
class KnowledgeProvider(Protocol):
    """Implemented by the platform (and by tapaworker_testing.FakeKnowledge locally)."""

    async def search(
        self, query: str, *, limit: int, filters: dict[str, Any] | None, context: ActionContext
    ) -> list[KnowledgeResult | dict[str, Any]]: ...


@runtime_checkable
class ResourceInvoker(Protocol):
    """Invokes another registry resource (workflow steps). Implemented by the platform; mocked locally."""

    async def invoke(self, ref: str, action: str, input: Any, *, context: ActionContext) -> Any: ...


@runtime_checkable
class KnowledgeWriter(Protocol):
    """Knowledge writes (knowledge.write). The gateway and tapaworker_testing.FakeKnowledge implement it."""

    async def add_document(
        self, document: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...

    async def delete_document(
        self, document_id: str, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...


@runtime_checkable
class CRMProvider(Protocol):
    """ctx.crm: the workspace's connected CRM (gateway ops crm/*)."""

    async def search_contacts(
        self, query: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> list[dict[str, Any]]: ...

    async def get_contact(
        self, id: str, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...

    async def upsert_contacts(
        self, records: list[dict[str, Any]], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...

    async def create_note(
        self, note: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...


@runtime_checkable
class EmailProvider(Protocol):
    """ctx.email (gateway op email/send)."""

    async def send(
        self, message: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...


@runtime_checkable
class CalendarProvider(Protocol):
    """ctx.calendar: the workspace's connected calendar (gateway ops calendar/*)."""

    async def availability(
        self, query: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> list[str]: ...

    async def create_booking(
        self, booking: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...

    async def cancel_booking(
        self, uid: str, reason: str | None, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...


_LOCAL_HINT = (
    "on the platform it is provided by the gateway; locally use tapaworker.mocks.json or the tapaworker_testing fakes"
)


def _unavailable(what: str) -> E.TapaworkerError:
    return E.UpstreamError(f"{what} is not available in this environment ({_LOCAL_HINT})", retryable=False)


def _compact(d: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


def _key(idempotency_key: str | None) -> dict[str, Any]:
    return {"idempotency_key": idempotency_key} if idempotency_key else {}


class Knowledge:
    """ctx.knowledge: search (knowledge.read), add_document / delete_document (knowledge.write)."""

    def __init__(self, ctx: ActionContext, provider: KnowledgeProvider | None) -> None:
        self._ctx = ctx
        self._provider = provider

    async def search(
        self, query: str, *, limit: int = 5, filters: dict[str, Any] | None = None
    ) -> list[KnowledgeResult]:
        """Search the workspace knowledge base. Needs knowledge.read."""
        self._ctx.require_permission("knowledge.read")
        if self._provider is None:
            raise E.InternalError(
                "knowledge.search is provided by the TapAworker platform; in tests use tapaworker_testing.FakeKnowledge"
            )
        if not 1 <= limit <= 50:
            raise E.InvalidInputError("limit must be between 1 and 50")
        raw = await self._provider.search(query, limit=limit, filters=filters, context=self._ctx)
        return [r if isinstance(r, KnowledgeResult) else KnowledgeResult.from_dict(r) for r in raw][:limit]

    def _writer(self, what: str) -> Any:
        if self._provider is None or not hasattr(self._provider, what):
            raise _unavailable(f"ctx.knowledge.{what}")
        return self._provider

    async def add_document(
        self,
        title: str,
        text: str,
        *,
        mime: str | None = None,
        source_ref: str | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        """Add a document to the workspace knowledge base. Needs knowledge.write. Returns {document_id, status}."""
        self._ctx.require_permission("knowledge.write")
        doc = _compact({"title": title, "text": text, "mime": mime, "source_ref": source_ref})
        result: dict[str, Any] = await self._writer("add_document").add_document(
            doc, context=self._ctx, **_key(idempotency_key)
        )
        return result

    async def delete_document(self, document_id: str, *, idempotency_key: str | None = None) -> dict[str, Any]:
        """Delete a document this install added. Needs knowledge.write. Returns {deleted}."""
        self._ctx.require_permission("knowledge.write")
        result: dict[str, Any] = await self._writer("delete_document").delete_document(
            document_id, context=self._ctx, **_key(idempotency_key)
        )
        return result


class _Contacts:
    def __init__(self, crm: CRM) -> None:
        self._crm = crm

    async def search(
        self,
        *,
        email: str | None = None,
        phone: str | None = None,
        query: str | None = None,
        limit: int = 10,
        idempotency_key: str | None = None,
    ) -> list[dict[str, Any]]:
        """Find contacts by email, phone or free text (at least one). Needs crm.read."""
        p = self._crm._need("crm.read")
        q = _compact({"email": email, "phone": phone, "query": query, "limit": limit})
        return list(await p.search_contacts(q, context=self._crm._ctx, **_key(idempotency_key)))

    async def get(self, id: str, *, idempotency_key: str | None = None) -> dict[str, Any]:
        """One contact by id (NOT_FOUND if there is none). Needs crm.read."""
        p = self._crm._need("crm.read")
        return dict(await p.get_contact(id, context=self._crm._ctx, **_key(idempotency_key)))

    async def upsert(self, records: list[dict[str, Any]], *, idempotency_key: str | None = None) -> dict[str, Any]:
        """Create or update contacts, matched on email then phone. Needs crm.write; counts one record each."""
        p = self._crm._need("crm.write")
        return dict(await p.upsert_contacts(list(records), context=self._crm._ctx, **_key(idempotency_key)))


class _Notes:
    def __init__(self, crm: CRM) -> None:
        self._crm = crm

    async def create(self, contact_id: str, body: str, *, idempotency_key: str | None = None) -> dict[str, Any]:
        """Add a note to a contact. Needs crm.write; counts one record. Returns {note_id}."""
        p = self._crm._need("crm.write")
        note = {"contact_id": contact_id, "body": body}
        return dict(await p.create_note(note, context=self._crm._ctx, **_key(idempotency_key)))


class CRM:
    """ctx.crm: contacts.search / get (crm.read), contacts.upsert and notes.create (crm.write)."""

    def __init__(self, ctx: ActionContext, provider: CRMProvider | None) -> None:
        self._ctx = ctx
        self._provider = provider
        self.contacts = _Contacts(self)
        self.notes = _Notes(self)

    def _need(self, permission: str) -> CRMProvider:
        self._ctx.require_permission(permission)
        if self._provider is None:
            raise _unavailable("ctx.crm")
        return self._provider


class Email:
    """ctx.email: send (email.send)."""

    def __init__(self, ctx: ActionContext, provider: EmailProvider | None) -> None:
        self._ctx = ctx
        self._provider = provider

    async def send(
        self,
        to: list[str],
        subject: str,
        text: str,
        *,
        cc: list[str] | None = None,
        html: str | None = None,
        reply_to: str | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        """Send an email, one copy per recipient. Needs email.send; counts len(to) + len(cc) recipients.
        Returns {sent, captured, message_ids}."""
        self._ctx.require_permission("email.send")
        if self._provider is None:
            raise _unavailable("ctx.email")
        recipients: list[str] = [to] if isinstance(to, str) else list(to)  # type: ignore[unreachable]
        message = _compact(
            {
                "to": recipients,
                "cc": None if cc is None else list(cc),
                "subject": subject,
                "text": text,
                "html": html,
                "reply_to": reply_to,
            }
        )
        return dict(await self._provider.send(message, context=self._ctx, **_key(idempotency_key)))


class _Bookings:
    def __init__(self, cal: Calendar) -> None:
        self._cal = cal

    async def create(
        self, start: str, attendee: dict[str, Any], *, notes: str | None = None, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        """Book a slot. Needs calendar.write. Returns {uid, start}."""
        p = self._cal._need("calendar.write")
        booking = _compact({"start": start, "attendee": attendee, "notes": notes})
        return dict(await p.create_booking(booking, context=self._cal._ctx, **_key(idempotency_key)))

    async def cancel(
        self, uid: str, reason: str | None = None, *, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        """Cancel a booking. Needs calendar.write. Returns {cancelled}."""
        p = self._cal._need("calendar.write")
        return dict(await p.cancel_booking(uid, reason, context=self._cal._ctx, **_key(idempotency_key)))


class Calendar:
    """ctx.calendar: availability (calendar.read), bookings.create / cancel (calendar.write)."""

    def __init__(self, ctx: ActionContext, provider: CalendarProvider | None) -> None:
        self._ctx = ctx
        self._provider = provider
        self.bookings = _Bookings(self)

    def _need(self, permission: str) -> CalendarProvider:
        self._ctx.require_permission(permission)
        if self._provider is None:
            raise _unavailable("ctx.calendar")
        return self._provider

    async def availability(
        self, start_date: str, end_date: str, *, time_zone: str | None = None, idempotency_key: str | None = None
    ) -> list[str]:
        """Free slot start times between two dates (YYYY-MM-DD, inclusive, at most 14 days). Needs calendar.read."""
        p = self._need("calendar.read")
        q = _compact({"start_date": start_date, "end_date": end_date, "time_zone": time_zone})
        return list(await p.availability(q, context=self._ctx, **_key(idempotency_key)))


class Resources:
    """ctx.resources: invoke a resource declared in dependencies.resources."""

    def __init__(self, ctx: ActionContext, invoker: ResourceInvoker | None) -> None:
        self._ctx = ctx
        self._invoker = invoker

    async def invoke(self, ref: str, action: str, input: Any, *, idempotency_key: str | None = None) -> Any:
        """Invoke `action` of another resource (`ref` = "<id>" or "<id>@<range>"). Its output is untrusted data.

        The id must be declared in dependencies.resources (else PERMISSION_DENIED, reason dependency_not_declared);
        the declared "<id>@<range>" is what is sent.
        """
        rid = ref.split("@", 1)[0]
        deps = (self._ctx.manifest.get("dependencies") or {}).get("resources")
        target = ref
        if isinstance(deps, list):
            dep = next((d for d in deps if isinstance(d, dict) and d.get("id") == rid), None)
            if dep is None:
                raise E.PermissionDeniedError(
                    f"ctx.resources.invoke: {rid} is not declared in dependencies.resources of tapaworker.resource.yaml",
                    details={"reason": "dependency_not_declared", "resource": rid},
                )
            target = f"{dep['id']}@{dep['version']}"
        if self._invoker is None:
            raise E.NotFoundError(
                f"cannot invoke {target}#{action}: other resources are invoked by the TapAworker platform; "
                "in tests use tapaworker_testing.FakeResources"
            )
        return await self._invoker.invoke(target, action, input, context=self._ctx, **_key(idempotency_key))


@dataclass
class Usage:
    external_calls: int = 0
    cost_usd: float | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"external_calls": self.external_calls}
        if self.cost_usd is not None:
            out["cost_usd"] = round(self.cost_usd, 6)
        return out


class ActionContext:
    """Passed to every action handler."""

    def __init__(
        self,
        *,
        request: dict[str, Any],
        action: dict[str, Any],
        manifest: dict[str, Any],
        granted: frozenset[str],
        config: Config,
        secrets: Secrets,
        logger: Logger,
        redactor: Redactor,
        deadline_monotonic: float,
        usage: Usage,
        metrics: dict[str, float],
        transport: httpx.BaseTransport | httpx.AsyncBaseTransport | None = None,
        knowledge: KnowledgeProvider | None = None,
        resources: ResourceInvoker | None = None,
        crm: CRMProvider | None = None,
        email: EmailProvider | None = None,
        calendar: CalendarProvider | None = None,
    ) -> None:
        from . import permissions as perms
        from .http import Fetcher

        c = request["context"]
        self.invocation_id: str = request["invocation_id"]
        self.action_id: str = action["id"]
        self.resource_id: str = manifest["id"]
        self.resource_version: str = manifest["version"]
        self.workspace_id: str = c["workspace_id"]
        self.department_id: str | None = c.get("department_id")
        self.worker_id: str = c["worker_id"]
        self.unit_id: str | None = c.get("unit_id")
        self.task_id: str | None = c.get("task_id")
        self.call_id: str | None = c.get("call_id")
        self.objective_id: str | None = c.get("objective_id")
        self.locale: str = c["locale"]
        self.timezone: str = c["timezone"]
        self.trace_id: str = c["trace_id"]
        self.env: str = c["env"]
        self.deadline_ms: int = c["deadline_ms"]
        # Effective permissions: granted ∩ declared by this action (both with implied ones expanded).
        self.permissions: frozenset[str] = granted & perms.expand(action.get("permissions") or [])
        self.config = config
        self.secrets = secrets
        self.logger = logger
        self.usage = usage
        self.metrics = metrics
        self.manifest = manifest
        self._redactor = redactor
        self._deadline = deadline_monotonic
        self.knowledge = Knowledge(self, knowledge)
        self.resources = Resources(self, resources)
        self.crm = CRM(self, crm)
        self.email = Email(self, email)
        self.calendar = Calendar(self, calendar)
        self._fetcher: Fetcher = Fetcher(
            allow=list((manifest.get("network") or {}).get("allow") or []),
            permissions=self.permissions,
            env=self.env,
            trace_id=self.trace_id,
            user_agent=f"tapaworker-resource/{self.resource_id}@{self.resource_version}",
            usage=usage,
            remaining=self.remaining_seconds,
            transport=transport,
        )

    # -- time
    def remaining_seconds(self) -> float:
        return max(0.0, self._deadline - time.monotonic())

    def remaining_ms(self) -> int:
        return int(self.remaining_seconds() * 1000)

    # -- permissions
    def has_permission(self, permission: str) -> bool:
        return permission in self.permissions

    def require_permission(self, permission: str) -> None:
        if permission not in self.permissions:
            raise E.PermissionDeniedError(
                f"permission {permission!r} is not available to action {self.action_id!r} "
                "(it must be declared by the action and granted by the workspace)",
                details={"permission": permission, "reason": "permission_not_granted"},
            )

    # -- http
    async def fetch(self, url: str, *, method: str = "GET", **kwargs: Any) -> httpx.Response:
        """HTTP request that enforces network.allow and internet.* permissions. See tapaworker.http.Fetcher.request."""
        return await self._fetcher.request(method, url, **kwargs)

    def fetch_sync(self, url: str, *, method: str = "GET", **kwargs: Any) -> httpx.Response:
        """Blocking variant of fetch, for sync handlers."""
        return self._fetcher.request_sync(method, url, **kwargs)

    # -- usage / metrics
    def add_cost(self, usd: float) -> None:
        self.usage.cost_usd = (self.usage.cost_usd or 0.0) + float(usd)

    def metric(self, name: str, value: float) -> None:
        if name == "duration_ms":
            raise ValueError("duration_ms is reserved")
        self.metrics[name] = float(value)

    def redact(self, value: Any) -> Any:
        return self._redactor.value(value)

    def __repr__(self) -> str:
        return f"ActionContext(action={self.action_id!r}, workspace={self.workspace_id!r}, worker={self.worker_id!r})"
