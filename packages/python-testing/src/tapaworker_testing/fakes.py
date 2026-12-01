"""Fakes for local tests: HTTP, knowledge base, other resources, and a network guard."""

from __future__ import annotations

import contextlib
import json as _json
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any

import httpx
from tapaworker import errors as E
from tapaworker.context import ActionContext, KnowledgeResult
from tapaworker.http import LOCAL_HOSTS, host_allowed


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
    """In-memory knowledge base implementing ctx.knowledge.search (term-overlap scoring)."""

    def __init__(self) -> None:
        self.documents: list[KnowledgeResult] = []
        self.queries: list[str] = []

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

    async def invoke(self, ref: str, action: str, input: Any, *, context: ActionContext) -> Any:
        resource_id = ref.split("@", 1)[0]
        self.calls.append((resource_id, action, input))
        handler = self._handlers.get((resource_id, action))
        if handler is None:
            raise E.NotFoundError(f"FakeResources has nothing registered for {resource_id}#{action}")
        return handler(input)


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
        if host in LOCAL_HOSTS:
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
