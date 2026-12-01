from __future__ import annotations

import time

import httpx
import pytest
from tapaworker import errors as E
from tapaworker.context import Usage
from tapaworker.http import Fetcher, host_allowed


@pytest.mark.parametrize(
    ("host", "allow", "ok"),
    [
        ("api.example.com", ["api.example.com"], True),
        ("API.Example.com.", ["api.example.com"], True),
        ("a.example.com", ["*.example.com"], True),
        ("a.b.example.com", ["*.example.com"], True),
        ("example.com", ["*.example.com"], False),
        ("evilexample.com", ["*.example.com"], False),
        ("api.example.com.evil.org", ["api.example.com"], False),
    ],
)
def test_host_allowed(host, allow, ok):
    assert host_allowed(host, allow) is ok


def fetcher(handler=None, *, perms=("internet.read", "internet.write"), env="prod", allow=("api.example.com",)):
    transport = httpx.MockTransport(handler or (lambda r: httpx.Response(200, json={"ok": True})))
    return Fetcher(
        allow=list(allow),
        permissions=frozenset(perms),
        env=env,
        trace_id="tr-1",
        user_agent="test/1",
        usage=Usage(),
        remaining=lambda: 5.0,
        transport=transport,
    )


@pytest.mark.parametrize(
    ("method", "url", "perms", "env"),
    [
        ("GET", "https://other.example.com/", ("internet.read",), "prod"),
        ("GET", "http://api.example.com/", ("internet.read",), "prod"),
        ("POST", "https://api.example.com/", ("internet.read",), "prod"),
        ("GET", "https://api.example.com/", (), "prod"),
        ("GET", "https://user:pw@api.example.com/", ("internet.read",), "prod"),
        ("GET", "http://localhost:8080/", ("internet.read",), "prod"),
    ],
)
def test_check_denies(method, url, perms, env):
    with pytest.raises(E.PermissionDeniedError):
        fetcher(perms=perms, env=env).check(method, url)


def test_localhost_allowed_only_locally():
    assert fetcher(perms=("internet.read",), env="local").check("GET", "http://localhost:8080/x").host == "localhost"


async def test_request_adds_headers_and_counts():
    seen = []

    def handler(r):
        seen.append(r)
        return httpx.Response(200, json={"ok": True})

    f = fetcher(handler)
    resp = await f.request("GET", "https://api.example.com/x", params={"q": "1"})
    assert resp.json() == {"ok": True}
    assert seen[0].headers["x-tapaworker-trace-id"] == "tr-1"
    assert "tapaworker-resource-sdk-python" in seen[0].headers["user-agent"]
    assert f.usage.external_calls == 1


@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [
        (401, "UNAUTHORIZED", False),
        (403, "UNAUTHORIZED", False),
        (404, "NOT_FOUND", False),
        (429, "RATE_LIMITED", True),
        (500, "UPSTREAM_ERROR", True),
        (422, "UPSTREAM_ERROR", False),
    ],
)
async def test_status_mapping(status, code, retryable):
    f = fetcher(lambda r: httpx.Response(status))
    with pytest.raises(E.TapaworkerError) as exc:
        await f.request("GET", "https://api.example.com/")
    assert exc.value.code == code and exc.value.retryable is retryable
    resp = await f.request("GET", "https://api.example.com/", raise_for_status=False)
    assert resp.status_code == status


async def test_transport_errors():
    def boom(r):
        raise httpx.ConnectError("refused")

    with pytest.raises(E.UpstreamError):
        await fetcher(boom).request("GET", "https://api.example.com/")

    def slow(r):
        raise httpx.ReadTimeout("slow")

    with pytest.raises(E.TimeoutError):
        await fetcher(slow).request("GET", "https://api.example.com/")


async def test_redirects_checked_per_hop_and_303_becomes_get():
    def handler(r):
        if r.url.path == "/start":
            return httpx.Response(303, headers={"location": "/next"})
        if r.url.path == "/next":
            assert r.method == "GET" and r.content == b""
            return httpx.Response(302, headers={"location": "https://evil.example.org/"})
        raise AssertionError("must not reach the evil host")

    f = fetcher(handler)
    with pytest.raises(E.PermissionDeniedError):
        await f.request("POST", "https://api.example.com/start", json={"a": 1})
    assert f.usage.external_calls == 2


def test_sync_request_and_deadline():
    f = fetcher()
    assert f.request_sync("GET", "https://api.example.com/").status_code == 200
    late = Fetcher(
        allow=["api.example.com"],
        permissions=frozenset({"internet.read"}),
        env="prod",
        trace_id="t",
        user_agent="u",
        usage=Usage(),
        remaining=lambda: 0.0,
        transport=httpx.MockTransport(lambda r: httpx.Response(200)),
    )
    with pytest.raises(E.TimeoutError):
        late.request_sync("GET", "https://api.example.com/")
    assert time.time() > 0
