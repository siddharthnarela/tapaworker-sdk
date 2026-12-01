"""ctx.fetch: an httpx wrapper that enforces `network.allow` and the internet.* permissions.

Every hop (including redirects) is checked before anything is sent, so violations fail the same way in local tests
as on the platform: PermissionDeniedError (PERMISSION_DENIED) and no request.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import httpx

from . import errors as E
from ._version import __version__
from .context import Usage

READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
MAX_REDIRECTS = 5
DEFAULT_TIMEOUT = 30.0


def host_allowed(host: str, allow: list[str]) -> bool:
    """Exact match, or `*.example.com` matching any subdomain (not the apex)."""
    host = host.lower().rstrip(".")
    for pattern in allow:
        pattern = pattern.lower()
        if pattern.startswith("*."):
            if host.endswith(pattern[1:]) and len(host) > len(pattern) - 1:
                return True
        elif host == pattern:
            return True
    return False


class Fetcher:
    def __init__(
        self,
        *,
        allow: list[str],
        permissions: frozenset[str],
        env: str,
        trace_id: str,
        user_agent: str,
        usage: Usage,
        remaining: Callable[[], float],
        transport: httpx.BaseTransport | httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.allow = allow
        self.permissions = permissions
        self.env = env
        self.trace_id = trace_id
        self.user_agent = f"{user_agent} tapaworker-resource-sdk-python/{__version__}"
        self.usage = usage
        self.remaining = remaining
        self.transport = transport

    # ------------------------------------------------------------------ policy

    def check(self, method: str, url: str | httpx.URL) -> httpx.URL:
        """Raise PermissionDeniedError unless this request is allowed. Returns the parsed URL."""
        method = method.upper()
        try:
            u = httpx.URL(url)
        except (httpx.InvalidURL, TypeError) as exc:
            raise E.InvalidInputError(f"invalid URL: {exc}") from None
        host = (u.host or "").lower()
        if not host:
            raise E.InvalidInputError("URL has no host")
        if u.userinfo:
            raise E.PermissionDeniedError("URLs with embedded credentials are not allowed", details={"host": host})
        needed = "internet.read" if method in READ_METHODS else "internet.write"
        if needed not in self.permissions:
            raise E.PermissionDeniedError(
                f"{method} requests need the {needed} permission (declared by the action and granted)",
                details={"permission": needed, "method": method},
            )
        local = host in LOCAL_HOSTS
        if local:
            if self.env != "local":
                raise E.PermissionDeniedError(
                    "requests to localhost are only allowed when env is local", details={"host": host}
                )
            if u.scheme not in ("http", "https"):
                raise E.PermissionDeniedError(f"scheme {u.scheme!r} is not allowed", details={"host": host})
            return u
        if u.scheme != "https":
            raise E.PermissionDeniedError(f"only https is allowed (got {u.scheme!r})", details={"host": host})
        if not host_allowed(host, self.allow):
            raise E.PermissionDeniedError(
                f"host {host!r} is not in network.allow", details={"host": host, "allow": list(self.allow)}
            )
        return u

    # ------------------------------------------------------------------ helpers

    def _timeout(self, timeout: float | None) -> float:
        remaining = self.remaining()
        if remaining <= 0:
            raise E.TimeoutError("no time left before the deadline")
        return min(remaining, timeout if timeout is not None else DEFAULT_TIMEOUT)

    def _headers(self, headers: dict[str, str] | None) -> dict[str, str]:
        out = {"user-agent": self.user_agent, "x-tapaworker-trace-id": self.trace_id}
        out.update(headers or {})
        return out

    @staticmethod
    def _next(resp: httpx.Response, method: str) -> tuple[str, httpx.URL] | None:
        if resp.status_code not in (301, 302, 303, 307, 308) or "location" not in resp.headers:
            return None
        target = resp.url.join(resp.headers["location"])
        if resp.status_code == 303 or (resp.status_code in (301, 302) and method not in ("GET", "HEAD")):
            method = "GET"
        return method, target

    @staticmethod
    def _map_transport_error(exc: Exception, host: str) -> E.TapaworkerError:
        if isinstance(exc, httpx.TimeoutException):
            return E.TimeoutError(f"request to {host} timed out")
        return E.UpstreamError(f"request to {host} failed: {type(exc).__name__}")

    @staticmethod
    def raise_for_status(resp: httpx.Response) -> None:
        """Map an HTTP error status to a TapaworkerError."""
        status, host = resp.status_code, resp.url.host
        if status < 400:
            return
        details = {"status": status, "host": host}
        if status in (401, 403):
            raise E.UnauthorizedError(f"{host} rejected the credentials (HTTP {status})", details=details)
        if status == 404:
            raise E.NotFoundError(f"{host} returned HTTP 404", details=details)
        if status == 429:
            retry_after = resp.headers.get("retry-after")
            if retry_after:
                details["retry_after"] = retry_after
            raise E.RateLimitedError(f"{host} is rate limiting (HTTP 429)", details=details)
        if status >= 500:
            raise E.UpstreamError(f"{host} failed (HTTP {status})", details=details)
        raise E.UpstreamError(f"{host} returned HTTP {status}", retryable=False, details=details)

    # ------------------------------------------------------------------ requests

    async def request(
        self,
        method: str,
        url: str,
        *,
        params: Any = None,
        headers: dict[str, str] | None = None,
        json: Any = None,
        data: Any = None,
        content: Any = None,
        timeout: float | None = None,
        raise_for_status: bool = True,
        follow_redirects: bool = True,
    ) -> httpx.Response:
        method = method.upper()
        u = self.check(method, url)
        kwargs: dict[str, Any] = {"transport": self.transport} if self.transport is not None else {}
        async with httpx.AsyncClient(follow_redirects=False, **kwargs) as client:
            req_kwargs: dict[str, Any] = {"params": params, "json": json, "data": data, "content": content}
            for _ in range(MAX_REDIRECTS + 1):
                try:
                    resp = await client.request(
                        method, u, headers=self._headers(headers), timeout=self._timeout(timeout), **req_kwargs
                    )
                except httpx.HTTPError as exc:
                    raise self._map_transport_error(exc, u.host) from None
                finally:
                    self.usage.external_calls += 1
                nxt = self._next(resp, method) if follow_redirects else None
                if nxt is None:
                    break
                method, u = nxt[0], self.check(nxt[0], nxt[1])
                req_kwargs = (
                    {"params": None, "json": None, "data": None, "content": None} if method == "GET" else req_kwargs
                )
            else:
                raise E.UpstreamError(f"too many redirects from {u.host}")
            await resp.aread()
        if raise_for_status:
            self.raise_for_status(resp)
        return resp

    def request_sync(
        self,
        method: str,
        url: str,
        *,
        params: Any = None,
        headers: dict[str, str] | None = None,
        json: Any = None,
        data: Any = None,
        content: Any = None,
        timeout: float | None = None,
        raise_for_status: bool = True,
        follow_redirects: bool = True,
    ) -> httpx.Response:
        method = method.upper()
        u = self.check(method, url)
        kwargs: dict[str, Any] = {"transport": self.transport} if self.transport is not None else {}
        with httpx.Client(follow_redirects=False, **kwargs) as client:
            req_kwargs: dict[str, Any] = {"params": params, "json": json, "data": data, "content": content}
            for _ in range(MAX_REDIRECTS + 1):
                try:
                    resp = client.request(
                        method, u, headers=self._headers(headers), timeout=self._timeout(timeout), **req_kwargs
                    )
                except httpx.HTTPError as exc:
                    raise self._map_transport_error(exc, u.host) from None
                finally:
                    self.usage.external_calls += 1
                nxt = self._next(resp, method) if follow_redirects else None
                if nxt is None:
                    break
                method, u = nxt[0], self.check(nxt[0], nxt[1])
                req_kwargs = (
                    {"params": None, "json": None, "data": None, "content": None} if method == "GET" else req_kwargs
                )
            else:
                raise E.UpstreamError(f"too many redirects from {u.host}")
            resp.read()
        if raise_for_status:
            self.raise_for_status(resp)
        return resp


def raise_for_status(resp: httpx.Response) -> None:
    """Map an HTTP error status to the standard TapaworkerError (use after fetch(..., raise_for_status=False))."""
    Fetcher.raise_for_status(resp)
