"""The platform gateway client (SPEC §3.4) and the services behind ctx.knowledge, ctx.crm, ctx.email, ctx.calendar and
ctx.resources.

Every call is ``POST http://platform.internal/v1/<op>`` sent through the egress proxy named in the invocation envelope
(httpx ``proxy=``, so the request line is in absolute form), with ``Proxy-Authorization: Basic base64("tw:" + token)``.
The client never reads proxy settings from the environment (``trust_env=False``), never uses CONNECT and never looks up
``platform.internal`` in DNS.

The runtime bootstrap calls ``gateway_services(url, proxy_url, token)`` per invocation and passes the result to
``Services(**...)``.
"""

from __future__ import annotations

import base64
import hashlib
import json
from typing import TYPE_CHECKING, Any, Protocol

import httpx

from . import errors as E
from ._version import __version__

if TYPE_CHECKING:
    from .context import ActionContext

PLATFORM_HOST = "platform.internal"
PLATFORM_BASE_URL = f"http://{PLATFORM_HOST}/v1"
MAX_GATEWAY_BODY_BYTES = 1_048_576
DEFAULT_CALL_TIMEOUT_S = 30.0
MAX_CALL_TIMEOUT_S = 120.0

#: The status the gateway uses for each code (spec/platform-gateway.schema.json x-status-for-code).
GATEWAY_STATUS_FOR_CODE: dict[str, int] = {
    "INVALID_INPUT": 400,
    "UNAUTHORIZED": 401,
    "PERMISSION_DENIED": 403,
    "NOT_FOUND": 404,
    "CONFIG_MISSING": 412,
    "RATE_LIMITED": 429,
    "INTERNAL": 500,
    "UPSTREAM_ERROR": 502,
    "TIMEOUT": 504,
}


def canonical_json(value: Any) -> str:
    """JSON with object keys sorted and no whitespace; non-ASCII characters are written as-is."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def idempotency_key(*, task_id: str | None, trace_id: str | None, invocation_id: str, op: str, body: Any) -> str:
    """The default Idempotency-Key: hex SHA-256 of ``<scope>\\n<op>\\n<canonical body>`` (scope: task, trace or
    invocation id, the first that is set)."""
    scope = task_id or trace_id or invocation_id
    return hashlib.sha256(f"{scope}\n{op}\n{canonical_json(body)}".encode()).hexdigest()


_default_key = idempotency_key


def _compact(body: dict[str, Any]) -> dict[str, Any]:
    """Optional fields the caller did not give are not sent."""
    return {k: v for k, v in body.items() if v is not None}


def error_for_status(status: int, message: str | None = None) -> E.TapaworkerError:
    """Map a response that is not a gateway body (proxy errors, crashes) to an SDK error by status."""
    text = message or f"the platform gateway answered HTTP {status}"
    details: dict[str, Any] = {"status": status}
    if status == 407:
        return E.PermissionDeniedError(
            "the platform refused this invocation's token", details={**details, "reason": "token_invalid"}
        )
    if status in (400, 413, 422):
        return E.InvalidInputError(text, details=details)
    if status == 401:
        return E.UnauthorizedError(text, details=details)
    if status == 403:
        return E.PermissionDeniedError(text, details=details)
    if status == 404:
        return E.NotFoundError(text, details=details)
    if status == 412:
        return E.ConfigMissingError(text, details=details)
    if status == 429:
        return E.RateLimitedError(text, details=details)
    if status == 504:
        return E.TimeoutError(text, details=details)
    if status == 408 or status >= 500:
        return E.UpstreamError(text, details=details)
    return E.UpstreamError(text, details=details, retryable=False)


def parse_gateway_response(status: int, text: str) -> dict[str, Any]:
    """Return the op's ``data``, or raise the matching TapaworkerError. A gateway error body keeps its code, message,
    retryable and details (details.reason included) unchanged."""
    try:
        body = json.loads(text) if text else None
    except ValueError:
        body = None
    if isinstance(body, dict) and body.get("ok") is True and 200 <= status < 300:
        data = body.get("data")
        return data if isinstance(data, dict) else {}
    if isinstance(body, dict) and body.get("ok") is False and isinstance(body.get("error"), dict):
        err = body["error"]
        message = err.get("message") if isinstance(err.get("message"), str) and err.get("message") else None
        message = message or f"the platform gateway answered HTTP {status}"
        details = err.get("details") if isinstance(err.get("details"), dict) else None
        code = err.get("code")
        if code not in E.ERROR_CODES:
            raise E.UpstreamError(message, details={**(details or {}), "status": status, "code_received": str(code)})
        retryable = err.get("retryable") if isinstance(err.get("retryable"), bool) else None
        raise E.error_for_code(str(code))(message, retryable=retryable, details=details)
    if 200 <= status < 300:
        raise E.UpstreamError("the platform gateway sent an unexpected response", details={"status": status})
    raise error_for_status(status)


class PlatformClient(Protocol):
    """Runs one gateway op. Implemented by GatewayClient (network) and FakePlatform (in process)."""

    async def call(
        self, op: str, body: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]: ...


class GatewayClient:
    """The network client: absolute-form requests to the egress proxy."""

    def __init__(
        self, url: str, proxy_url: str, token: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        base = httpx.URL(url)
        if base.scheme != "http":
            raise ValueError(f"the platform gateway URL must be http:// (got {base.scheme})")
        if httpx.URL(proxy_url).scheme != "http":
            raise ValueError("the egress proxy URL must be http://")
        self.base_url = str(url).rstrip("/")
        self.proxy_url = proxy_url
        auth = base64.b64encode(f"tw:{token}".encode()).decode("ascii")
        self._proxy = httpx.Proxy(proxy_url, headers={"Proxy-Authorization": f"Basic {auth}"})
        self._transport = transport

    def __repr__(self) -> str:  # never show the token
        return f"GatewayClient(url={self.base_url!r}, proxy={self.proxy_url!r})"

    async def call(
        self, op: str, body: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        payload = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(payload) > MAX_GATEWAY_BODY_BYTES:
            raise E.InvalidInputError(
                f"the request to {op} is larger than 1 MB", details={"op": op, "bytes": len(payload)}
            )
        remaining = context.remaining_seconds()
        if remaining <= 0:
            raise E.TimeoutError(f"no time left to call {op}")
        key = idempotency_key or _default_key(
            task_id=context.task_id, trace_id=context.trace_id, invocation_id=context.invocation_id, op=op, body=body
        )
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Idempotency-Key": key,
            "User-Agent": f"tapaworker-resource-sdk-python/{__version__}",
        }
        if context.trace_id:
            headers["X-Tapaworker-Trace"] = context.trace_id
        timeout = min(remaining, MAX_CALL_TIMEOUT_S)
        kwargs: dict[str, Any] = {"trust_env": False, "timeout": timeout, "follow_redirects": False}
        if self._transport is not None:
            kwargs["transport"] = self._transport
        else:
            kwargs["proxy"] = self._proxy
        try:
            async with (
                httpx.AsyncClient(**kwargs) as client,
                client.stream("POST", f"{self.base_url}/{op}", content=payload, headers=headers) as res,
            ):
                chunks: list[bytes] = []
                size = 0
                async for chunk in res.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_GATEWAY_BODY_BYTES:
                        raise E.UpstreamError(f"the response of {op} is larger than 1 MB", retryable=False)
                    chunks.append(chunk)
                status = res.status_code
        except httpx.TimeoutException:
            raise E.TimeoutError(f"the platform call {op} did not finish in time") from None
        except httpx.HTTPError as exc:
            raise E.UpstreamError(
                f"could not reach the platform gateway for {op}", details={"op": op, "reason": type(exc).__name__}
            ) from None
        return parse_gateway_response(status, b"".join(chunks).decode("utf-8", errors="replace"))


# ---------------------------------------------------------------------------------------------- typed services


class _Ops:
    def __init__(self, client: PlatformClient) -> None:
        self._client = client

    async def _call(
        self, op: str, body: dict[str, Any], context: ActionContext, idempotency_key: str | None
    ) -> dict[str, Any]:
        return await self._client.call(op, body, context=context, idempotency_key=idempotency_key)


class GatewayKnowledge(_Ops):
    """KnowledgeProvider + knowledge writes over the gateway."""

    async def search(
        self, query: str, *, limit: int, filters: dict[str, Any] | None, context: ActionContext
    ) -> list[dict[str, Any]]:
        data = await self._call(
            "knowledge/search", _compact({"query": query, "limit": limit, "filters": filters}), context, None
        )
        results = data.get("results")
        return list(results) if isinstance(results, list) else []

    async def add_document(
        self, document: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call("knowledge/documents", _compact(dict(document)), context, idempotency_key)

    async def delete_document(
        self, document_id: str, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call("knowledge/documents/delete", {"document_id": document_id}, context, idempotency_key)


class GatewayCRM(_Ops):
    async def search_contacts(
        self, query: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> list[dict[str, Any]]:
        data = await self._call("crm/contacts/search", _compact(dict(query)), context, idempotency_key)
        contacts = data.get("contacts")
        return list(contacts) if isinstance(contacts, list) else []

    async def get_contact(
        self, id: str, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        data = await self._call("crm/contacts/get", {"id": id}, context, idempotency_key)
        contact = data.get("contact")
        return contact if isinstance(contact, dict) else {}

    async def upsert_contacts(
        self, records: list[dict[str, Any]], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call("crm/contacts/upsert", {"records": records}, context, idempotency_key)

    async def create_note(
        self, note: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call(
            "crm/notes", {"contact_id": note["contact_id"], "body": note["body"]}, context, idempotency_key
        )


class GatewayEmail(_Ops):
    async def send(
        self, message: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call("email/send", _compact(dict(message)), context, idempotency_key)


class GatewayCalendar(_Ops):
    async def availability(
        self, query: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> list[str]:
        data = await self._call("calendar/availability", _compact(dict(query)), context, idempotency_key)
        slots = data.get("slots")
        return list(slots) if isinstance(slots, list) else []

    async def create_booking(
        self, booking: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call("calendar/bookings", _compact(dict(booking)), context, idempotency_key)

    async def cancel_booking(
        self, uid: str, reason: str | None, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await self._call(
            "calendar/bookings/cancel", _compact({"uid": uid, "reason": reason}), context, idempotency_key
        )


class GatewayResources(_Ops):
    """ResourceInvoker over the gateway (resources/invoke)."""

    async def invoke(
        self, ref: str, action: str, input: Any, *, context: ActionContext, idempotency_key: str | None = None
    ) -> Any:
        body = {"ref": ref, "action": action, "input": {} if input is None else input}
        data = await self._call("resources/invoke", body, context, idempotency_key)
        return data.get("output")


def platform_services(client: PlatformClient) -> dict[str, Any]:
    """The typed services over any PlatformClient: ``{knowledge, resources, crm, email, calendar}``."""
    return {
        "knowledge": GatewayKnowledge(client),
        "resources": GatewayResources(client),
        "crm": GatewayCRM(client),
        "email": GatewayEmail(client),
        "calendar": GatewayCalendar(client),
    }


def gateway_services(url: str, proxy_url: str, token: str) -> dict[str, Any]:
    """The platform services for one invocation, all calling the gateway through the egress proxy:
    ``{"knowledge", "resources", "crm", "email", "calendar"}``, ready for ``Services(**gateway_services(...))``."""
    return platform_services(GatewayClient(url, proxy_url, token))
