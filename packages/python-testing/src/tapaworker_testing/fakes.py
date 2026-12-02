"""Fakes for local tests: HTTP, knowledge base, CRM, email, calendar, other resources, a fake platform gateway
(a real socket that plays the egress proxy), and a network guard."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json as _json
import re
import threading
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import httpx
from tapaworker import errors as E
from tapaworker.context import ActionContext, KnowledgeResult
from tapaworker.fake_platform import FakeCall, FakePlatform
from tapaworker.http import LOCAL_HOSTS, host_allowed
from tapaworker.platform import (
    GATEWAY_STATUS_FOR_CODE,
    MAX_GATEWAY_BODY_BYTES,
    PLATFORM_BASE_URL,
    PLATFORM_HOST,
    gateway_services,
)


class UnexpectedRequest(AssertionError):
    """A request reached FakeHTTP that no route matches."""


@dataclass
class Route:
    method: str
    url: str | re.Pattern[str]
    responder: Callable[[httpx.Request], httpx.Response]
    times: int | None = None
    calls: list[httpx.Request] = field(default_factory=list)

    def matches(self, request: httpx.Request) -> bool:
        if self.method not in ("*", request.method):
            return False
        if self.times is not None and len(self.calls) >= self.times:
            return False
        full = str(request.url)
        if isinstance(self.url, re.Pattern):
            return bool(self.url.search(full))
        if "?" in self.url:
            return full == self.url
        return full.split("?", 1)[0] == self.url

    @property
    def called(self) -> bool:
        return bool(self.calls)


class FakeHTTP:
    """Canned HTTP responses for ctx.fetch. No real network: unmatched requests fail the test.

    fake_http.get("https://api.example.com/items", json={"items": []})
    fake_http.post(re.compile(r"/items$"), status=201, json={"id": "1"})
    fake_http.add("GET", url, handler=lambda request: httpx.Response(200, json=...))
    """

    def __init__(self) -> None:
        self.routes: list[Route] = []
        self.requests: list[httpx.Request] = []
        self.unmatched: list[httpx.Request] = []

    def add(
        self,
        method: str,
        url: str | re.Pattern[str],
        *,
        status: int = 200,
        json: Any = None,
        text: str | None = None,
        content: bytes | None = None,
        headers: dict[str, str] | None = None,
        handler: Callable[[httpx.Request], httpx.Response] | None = None,
        times: int | None = None,
    ) -> Route:
        def respond(request: httpx.Request) -> httpx.Response:
            if handler is not None:
                return handler(request)
            if json is not None:
                return httpx.Response(status, json=json, headers=headers)
            if text is not None:
                return httpx.Response(status, text=text, headers=headers)
            return httpx.Response(status, content=content or b"", headers=headers)

        route = Route(method.upper(), url, respond, times)
        self.routes.append(route)
        return route

    def get(self, url: str | re.Pattern[str], **kw: Any) -> Route:
        return self.add("GET", url, **kw)

    def post(self, url: str | re.Pattern[str], **kw: Any) -> Route:
        return self.add("POST", url, **kw)

    def put(self, url: str | re.Pattern[str], **kw: Any) -> Route:
        return self.add("PUT", url, **kw)

    def patch(self, url: str | re.Pattern[str], **kw: Any) -> Route:
        return self.add("PATCH", url, **kw)

    def delete(self, url: str | re.Pattern[str], **kw: Any) -> Route:
        return self.add("DELETE", url, **kw)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.requests.append(request)
        for route in self.routes:
            if route.matches(request):
                route.calls.append(request)
                return route.responder(request)
        self.unmatched.append(request)
        raise UnexpectedRequest(f"no FakeHTTP route for {request.method} {request.url}")

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def assert_all_called(self) -> None:
        missing = [f"{r.method} {r.url}" for r in self.routes if not r.called]
        if missing:
            raise AssertionError("routes never called: " + ", ".join(missing))

    @staticmethod
    def json_body(request: httpx.Request) -> Any:
        return _json.loads(request.content or b"null")


class FakeKnowledge:
    """In-memory knowledge base implementing ctx.knowledge.search (term-overlap scoring) and the knowledge.write
    capabilities (add_document / delete_document; see `added`)."""

    def __init__(self) -> None:
        self.documents: list[KnowledgeResult] = []
        self.queries: list[str] = []
        #: Documents added through ctx.knowledge.add_document: {document_id, title, text, mime, source_ref}.
        self.added: list[dict[str, Any]] = []
        self.deleted: list[str] = []

    async def add_document(
        self, document: dict[str, Any], *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        text = str(document.get("text") or "")
        if not document.get("title") or not text or len(text) > 200_000:
            raise E.InvalidInputError("a document needs a title and 1-200000 characters of text")
        if document.get("mime", "text/plain") not in ("text/plain", "text/markdown"):
            raise E.InvalidInputError("mime must be text/plain or text/markdown")
        doc_id = f"doc-added-{len(self.added) + 1}"
        self.added.append({"document_id": doc_id, **document})
        self.add(text, id=doc_id, source=document.get("source_ref"), metadata={"title": document["title"]})
        return {"document_id": doc_id, "status": "indexed"}

    async def delete_document(
        self, document_id: str, *, context: ActionContext, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        if not any(d["document_id"] == document_id for d in self.added):
            raise E.NotFoundError(f"no document {document_id} added by this resource")
        self.added = [d for d in self.added if d["document_id"] != document_id]
        self.documents = [d for d in self.documents if d.id != document_id]
        self.deleted.append(document_id)
        return {"deleted": True}

    def add(
        self, text: str, *, id: str | None = None, source: str | None = None, metadata: dict[str, Any] | None = None
    ) -> None:
        self.documents.append(
            KnowledgeResult(
                id=id or f"doc-{len(self.documents) + 1}", text=text, source=source, metadata=metadata or {}
            )
        )

    async def search(
        self, query: str, *, limit: int, filters: dict[str, Any] | None, context: ActionContext
    ) -> list[KnowledgeResult | dict[str, Any]]:
        self.queries.append(query)
        terms = {t for t in re.findall(r"\w+", query.lower()) if len(t) > 2}
        scored = []
        for doc in self.documents:
            if filters and any(doc.metadata.get(k) != v for k, v in filters.items()):
                continue
            words = set(re.findall(r"\w+", doc.text.lower()))
            score = len(terms & words) / max(1, len(terms))
            if score > 0:
                scored.append(KnowledgeResult(doc.id, doc.text, round(score, 4), doc.source, doc.metadata))
        scored.sort(key=lambda r: r.score, reverse=True)
        return list(scored[:limit])


class FakeResources:
    """Stands in for other registry resources that workflow steps call.

    fake_resources.register("crm-lookup", "find_contact", {"found": True, "first_name": "Asha"})
    fake_resources.register("crm-lookup", "find_contact", lambda input: {...})
    fake_resources.fail("crm-lookup", "find_contact", "UPSTREAM_ERROR")
    """

    def __init__(self) -> None:
        self._handlers: dict[tuple[str, str], Callable[[Any], Any]] = {}
        self.calls: list[tuple[str, str, Any]] = []
        #: The exact refs sent ("<id>@<declared range>").
        self.refs: list[str] = []

    def register(self, resource_id: str, action: str, output: Any) -> None:
        if callable(output):
            self._handlers[(resource_id, action)] = output
            return

        def constant(_input: Any) -> Any:
            return output

        self._handlers[(resource_id, action)] = constant

    def fail(self, resource_id: str, action: str, code: str, message: str = "simulated failure") -> None:
        def raise_(_input: Any) -> Any:
            raise E.error_for_code(code)(message)

        self._handlers[(resource_id, action)] = raise_

    async def invoke(
        self, ref: str, action: str, input: Any, *, context: ActionContext, idempotency_key: str | None = None
    ) -> Any:
        resource_id = ref.split("@", 1)[0]
        self.refs.append(ref)
        self.calls.append((resource_id, action, input))
        handler = self._handlers.get((resource_id, action))
        if handler is None:
            raise E.NotFoundError(f"FakeResources has nothing registered for {resource_id}#{action}")
        return handler(input)


class _View:
    def __init__(self, platform: FakePlatform) -> None:
        self.platform = platform

    def _calls(self, prefix: str) -> list[FakeCall]:
        return [c for c in self.platform.calls if c.op.startswith(prefix)]


class FakeCRM(_View):
    """The fake CRM behind ctx.crm (a view over a FakePlatform). Seed with add_contact; inspect contacts, notes, calls."""

    def __init__(self, platform: FakePlatform | None = None) -> None:
        super().__init__(platform or FakePlatform())

    @property
    def contacts(self) -> list[dict[str, Any]]:
        return self.platform.contacts

    @property
    def notes(self) -> list[dict[str, Any]]:
        return self.platform.notes

    @property
    def calls(self) -> list[FakeCall]:
        return self._calls("crm/")

    def add_contact(self, **contact: Any) -> dict[str, Any]:
        c = {"email": None, "phone": None, "firstname": None, "lastname": None, "company": None, **contact}
        c.setdefault("id", f"c_seed_{len(self.platform.contacts) + 1}")
        if c["id"] is None:
            c["id"] = f"c_seed_{len(self.platform.contacts) + 1}"
        self.platform.contacts.append(c)
        return c

    def disconnect(self) -> None:
        """Simulate a workspace without a connected CRM (CONFIG_MISSING)."""
        self.platform.connected["crm"] = False

    @property
    def provider(self) -> Any:
        return self.platform.services()["crm"]


class FakeEmail(_View):
    """The fake mail sender behind ctx.email: one record per recipient copy."""

    def __init__(self, platform: FakePlatform | None = None) -> None:
        super().__init__(platform or FakePlatform())

    @property
    def outbox(self) -> list[dict[str, Any]]:
        return self.platform.emails

    @property
    def sent(self) -> list[dict[str, Any]]:
        return [e for e in self.platform.emails if not e["captured"]]

    @property
    def captured(self) -> list[dict[str, Any]]:
        return [e for e in self.platform.emails if e["captured"]]

    @property
    def calls(self) -> list[FakeCall]:
        return self._calls("email/")

    @property
    def provider(self) -> Any:
        return self.platform.services()["email"]


class FakeCalendar(_View):
    """The fake calendar behind ctx.calendar: free slots and bookings."""

    def __init__(self, platform: FakePlatform | None = None) -> None:
        super().__init__(platform or FakePlatform())

    @property
    def slots(self) -> list[str]:
        return self.platform.slots

    @property
    def bookings(self) -> list[dict[str, Any]]:
        return self.platform.bookings

    @property
    def calls(self) -> list[FakeCall]:
        return self._calls("calendar/")

    def add_slots(self, *slots: str) -> None:
        self.platform.slots.extend(slots)

    @property
    def provider(self) -> Any:
        return self.platform.services()["calendar"]


@dataclass
class GatewayRequest:
    """One request the fake gateway (the "proxy") received."""

    method: str
    target: str
    op: str
    headers: dict[str, str]
    text: str
    body: Any


class FakeGateway:
    """The fake platform behind a real socket that plays the egress proxy (like the platform's): it accepts only
    ``POST http://platform.internal/v1/<op>`` in absolute form with ``Proxy-Authorization: Basic tw:<token>``,
    records every request and answers from a FakePlatform (or ``respond(request) -> (status, body | text) | None``).

        with FakeGateway(FakePlatform(contacts=[...])) as gw:
            services = gateway_services(gw.url, gw.proxy_url, gw.token)
    """

    def __init__(
        self,
        platform: FakePlatform | None = None,
        *,
        token: str = "tok_fake_gateway",  # noqa: S107 - a fake egress token for local tests
        respond: Callable[[GatewayRequest], tuple[int, Any, str] | None] | None = None,
    ) -> None:
        self.platform = platform or FakePlatform()
        self.token = token
        self.respond = respond
        self.url = PLATFORM_BASE_URL
        self.requests: list[GatewayRequest] = []
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.proxy_url = ""

    def services(self) -> dict[str, Any]:
        return gateway_services(self.url, self.proxy_url, self.token)

    def start(self) -> FakeGateway:
        gateway = self
        expected = "Basic " + base64.b64encode(f"tw:{self.token}".encode()).decode()
        prefix = f"{PLATFORM_BASE_URL}/"

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def _send(
                self, status: int, body: Any = None, text: str | None = None, ctype: str = "application/json"
            ) -> None:
                data = (text if text is not None else _json.dumps(body)).encode()
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(data)

            def do_CONNECT(self) -> None:
                self._send(403, text="Forbidden", ctype="text/plain")

            def do_GET(self) -> None:
                self._send(405, text="Method Not Allowed", ctype="text/plain")

            def do_POST(self) -> None:
                length = self.headers.get("Content-Length")
                raw = self.rfile.read(int(length)) if length and int(length) <= MAX_GATEWAY_BODY_BYTES else b""
                text = raw.decode("utf-8", errors="replace")
                try:
                    body = _json.loads(text) if text else None
                except ValueError:
                    body = None
                target = self.path
                req = GatewayRequest(
                    "POST",
                    target,
                    target[len(prefix) :] if target.startswith(prefix) else "",
                    {k.lower(): v for k, v in self.headers.items()},
                    text,
                    body,
                )
                gateway.requests.append(req)
                if not target.startswith(prefix):
                    return self._send(403, text="Forbidden", ctype="text/plain")
                if self.headers.get("Proxy-Authorization") != expected:
                    return self._send(407, text="Proxy Authentication Required", ctype="text/plain")
                if self.headers.get("Transfer-Encoding") or length is None:
                    return self._send(411, text="Length Required", ctype="text/plain")
                if int(length) > MAX_GATEWAY_BODY_BYTES:
                    return self._send(413, text="Payload Too Large", ctype="text/plain")
                canned = gateway.respond(req) if gateway.respond else None
                if canned is not None:
                    status, payload, ctype = canned
                    if isinstance(payload, str):
                        return self._send(status, text=payload, ctype=ctype)
                    return self._send(status, payload, ctype=ctype)
                if not isinstance(body, dict):
                    err = {"code": "INVALID_INPUT", "message": "the body must be a JSON object", "retryable": False}
                    return self._send(400, {"ok": False, "error": err})
                try:
                    data = asyncio.run(
                        gateway.platform.handle(req.op, body, idempotency_key=self.headers.get("Idempotency-Key"))
                    )
                except E.TapaworkerError as exc:
                    return self._send(GATEWAY_STATUS_FOR_CODE.get(exc.code, 500), {"ok": False, "error": exc.to_dict()})
                counted = {
                    "email/send": len(body.get("to") or []) + len(body.get("cc") or []),
                    "crm/contacts/upsert": len(body.get("records") or []),
                    "crm/notes": 1,
                }.get(req.op, 0)
                self._send(200, {"ok": True, "data": data, "usage": {"cost_usd": 0, "counted": counted}})

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.proxy_url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def close(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None

    def __enter__(self) -> FakeGateway:
        return self.start()

    def __exit__(self, *exc: object) -> None:
        self.close()


class NetworkBlocked(AssertionError):
    """A test tried to use the real network."""


@contextlib.contextmanager
def network_guard(allow: list[str], *, live: bool = False) -> Iterator[None]:
    """Block real HTTP from httpx transports (respx-style), so tests never touch the network by accident.

    With live=True, hosts in `allow` (the manifest's network.allow) may be reached; others are still refused with
    PermissionDeniedError, as on the platform. Fake transports (FakeHTTP) are unaffected.
    """
    sync_orig = httpx.HTTPTransport.handle_request
    async_orig = httpx.AsyncHTTPTransport.handle_async_request

    def check(request: httpx.Request) -> None:
        host = request.url.host
        if (
            host in LOCAL_HOSTS or host == PLATFORM_HOST
        ):  # the platform gateway is reached through the proxy, not the internet
            return
        if not host_allowed(host, allow):
            raise E.PermissionDeniedError(f"host {host!r} is not in network.allow")
        if not live:
            raise NetworkBlocked(
                f"real network access to {host} in a test; use the fake_http fixture, or mark the test "
                "@pytest.mark.tapaworker_live and set TAPAWORKER_LIVE=1"
            )

    def sync_handle(self: httpx.HTTPTransport, request: httpx.Request) -> httpx.Response:
        check(request)
        return sync_orig(self, request)

    async def async_handle(self: httpx.AsyncHTTPTransport, request: httpx.Request) -> httpx.Response:
        check(request)
        return await async_orig(self, request)

    httpx.HTTPTransport.handle_request = sync_handle  # type: ignore[method-assign]
    httpx.AsyncHTTPTransport.handle_async_request = async_handle  # type: ignore[method-assign]
    try:
        yield
    finally:
        httpx.HTTPTransport.handle_request = sync_orig  # type: ignore[method-assign]
        httpx.AsyncHTTPTransport.handle_async_request = async_orig  # type: ignore[method-assign]
