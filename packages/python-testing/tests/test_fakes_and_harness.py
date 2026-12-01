from __future__ import annotations

import asyncio
import re
from pathlib import Path

import httpx
import pytest
from tapaworker import errors as E
from tapaworker_testing import FakeHTTP, FakeKnowledge, FakeResources, NetworkBlocked, ResourceHarness, network_guard
from tapaworker_testing.conformance import check_manifest_fixtures

REPO = Path(__file__).resolve().parents[3]
PY = REPO / "spec/conformance/resources/python"


def test_fake_http_routes_and_unmatched():
    fake = FakeHTTP()
    once = fake.get("https://api.example.com/a", json={"n": 1}, times=1)
    fake.get(re.compile(r"/a$"), status=500)
    client = httpx.Client(transport=fake.transport)
    assert client.get("https://api.example.com/a?x=1").json() == {"n": 1}
    assert client.get("https://api.example.com/a").status_code == 500
    assert once.called
    with pytest.raises(AssertionError, match="no FakeHTTP route"):
        client.post("https://api.example.com/other")
    assert len(fake.unmatched) == 1
    fake.put("https://api.example.com/never")
    with pytest.raises(AssertionError, match="never called"):
        fake.assert_all_called()


def test_fake_knowledge_ranks_by_overlap():
    kb = FakeKnowledge()
    kb.add("refund policy takes five days", source="a")
    kb.add("shipping is free", source="b", metadata={"lang": "en"})
    results = asyncio.run(kb.search("refund days", limit=5, filters=None, context=None))  # type: ignore[arg-type]
    assert [r.source for r in results] == ["a"]
    assert asyncio.run(kb.search("shipping", limit=5, filters={"lang": "hi"}, context=None)) == []  # type: ignore[arg-type]


def test_fake_resources():
    fr = FakeResources()
    fr.register("crm", "find", {"found": True})
    fr.register("crm", "echo", lambda i: i)
    fr.fail("crm", "boom", "RATE_LIMITED")
    assert asyncio.run(fr.invoke("crm@^1", "find", {}, context=None)) == {"found": True}  # type: ignore[arg-type]
    assert asyncio.run(fr.invoke("crm@^1", "echo", {"a": 1}, context=None)) == {"a": 1}  # type: ignore[arg-type]
    with pytest.raises(E.RateLimitedError):
        asyncio.run(fr.invoke("crm@^1", "boom", {}, context=None))  # type: ignore[arg-type]
    with pytest.raises(E.NotFoundError):
        asyncio.run(fr.invoke("other@1", "x", {}, context=None))  # type: ignore[arg-type]


def test_network_guard_blocks_real_http():
    with network_guard(["api.example.com"]):
        with pytest.raises(NetworkBlocked):
            httpx.get("https://api.example.com/")
        with pytest.raises(E.PermissionDeniedError):
            httpx.get("https://elsewhere.example.org/")
    assert httpx.HTTPTransport.handle_request.__name__ == "handle_request"  # restored


def test_harness_invoke_and_context():
    h = ResourceHarness(PY, config={"greeting": "Hey"})
    assert h.invoke("echo", {"message": "a"}).assert_ok()["greeting"] == "Hey"
    h.invoke("echo", {}).assert_error("INVALID_INPUT")
    with pytest.raises(AssertionError, match="expected error NOT_FOUND"):
        h.invoke("echo", {"message": "a"}).assert_error("NOT_FOUND")
    ctx = h.context("fetch", permissions=["internet.read"])
    assert ctx.has_permission("internet.read") and ctx.remaining_ms() > 0
    assert h.module is not None and hasattr(h.module, "echo")


def test_harness_flags_unexpected_requests():
    h = ResourceHarness(PY, config={"greeting": "x"})
    with pytest.raises(AssertionError, match="no fake_http route"):
        h.invoke("fetch", {"url": "https://allowed.example.com/"})


async def test_harness_ainvoke():
    h = ResourceHarness(PY, config={"greeting": "x"})
    h.fake_http.get("https://allowed.example.com/", status=204)
    r = await h.ainvoke("fetch", {"url": "https://allowed.example.com/"})
    assert r.assert_ok() == {"status": 204} and r.usage["external_calls"] == 1
    with pytest.raises(RuntimeError, match="ainvoke"):
        h.invoke("echo", {"message": "x"})


def test_manifest_fixture_checker():
    results = check_manifest_fixtures(REPO / "spec/conformance/manifests")
    assert results and all(r.passed for r in results), [r for r in results if not r.passed]
