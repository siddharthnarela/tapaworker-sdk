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


class Knowledge:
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
        return [r if isinstance(r, KnowledgeResult) else KnowledgeResult(**r) for r in raw][:limit]


class Resources:
    def __init__(self, ctx: ActionContext, invoker: ResourceInvoker | None) -> None:
        self._ctx = ctx
        self._invoker = invoker

    async def invoke(self, ref: str, action: str, input: Any) -> Any:
        """Invoke `action` of another resource (`ref` = "<id>@<range>"). Its output is untrusted data."""
        if self._invoker is None:
            raise E.NotFoundError(
                f"cannot invoke {ref}#{action}: other resources are invoked by the TapAworker platform; "
                "in tests use tapaworker_testing.FakeResources"
            )
        return await self._invoker.invoke(ref, action, input, context=self._ctx)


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
                details={"permission": permission},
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
