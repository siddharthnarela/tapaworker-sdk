"""Platform capabilities (SPEC §3.3/3.4): local permission checks, the gateway client, error mapping, fakes, mocks."""

from __future__ import annotations

import asyncio
import base64
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from conftest import action, base_manifest, request, write_project
from tapaworker import Services
from tapaworker import errors as E
from tapaworker.fake_platform import FakePlatform
from tapaworker.invoke import handle_message
from tapaworker.platform import (
    PLATFORM_BASE_URL,
    canonical_json,
    gateway_services,
    idempotency_key,
    parse_gateway_response,
)

CRM_CODE = """
from tapaworker import ActionContext, Resource
resource = Resource()

@resource.action("echo")
async def echo(input, ctx: ActionContext):
    contacts = await ctx.crm.contacts.search(email=input.get("text"))
    sent = await ctx.email.send([input.get("text")], "Hello", "Hi there")
    dep = await ctx.resources.invoke("crm-lookup", "find_contact", {"email": input.get("text")})
    return {"ids": [c["id"] for c in contacts], "sent": sent["sent"], "dep": dep}
"""


def crm_manifest(permissions: list[str]) -> dict[str, Any]:
    return base_manifest(
        schema_version="1.1",
        permissions=permissions,
        dependencies={"resources": [{"id": "crm-lookup", "version": "^1.2.0"}]},
        actions=[action("echo", permissions=permissions, side_effects="external", risk="high", requires_approval=True)],
    )


def run(resource: Any, req: dict[str, Any], services: Services | None = None) -> dict[str, Any]:
    return asyncio.run(handle_message(resource, req, services=services))


def test_capabilities_over_the_fake_gateway_socket(project):
    from tapaworker_testing import FakeGateway

    fake = FakePlatform(
        contacts=[{"id": "c_1", "email": "asha@example.com"}],
        resources={"crm-lookup#find_contact": {"output": {"found": True}}},
    )
    r = project(crm_manifest(["crm.read", "email.send"]), CRM_CODE)
    with FakeGateway(fake) as gw:
        services = Services(**gateway_services(gw.url, gw.proxy_url, gw.token))
        resp = run(r, request("echo", {"text": "asha@example.com"}, permissions=["crm.read", "email.send"]), services)
        assert resp["status"] == "ok", resp
        assert resp["output"] == {"ids": ["c_1"], "sent": 1, "dep": {"found": True}}
        first = gw.requests[0]
        assert first.target == f"{PLATFORM_BASE_URL}/crm/contacts/search"
        assert first.headers["host"] == "platform.internal"
        assert first.headers["proxy-authorization"] == "Basic " + base64.b64encode(f"tw:{gw.token}".encode()).decode()
        assert first.headers["x-tapaworker-trace"] == "tr"
        assert first.body == {"email": "asha@example.com", "limit": 10}
        assert [q.op for q in gw.requests] == ["crm/contacts/search", "email/send", "resources/invoke"]
        assert gw.requests[2].body["ref"] == "crm-lookup@^1.2.0"  # the declared range


def test_local_permission_check_sends_nothing(project):
    from tapaworker_testing import FakeGateway

    r = project(crm_manifest(["crm.read"]), CRM_CODE)
    with FakeGateway() as gw:
        services = Services(**gateway_services(gw.url, gw.proxy_url, gw.token))
        resp = run(r, request("echo", {"text": "a@example.com"}, permissions=["crm.read", "email.send"]), services)
        # email.send is granted but the action does not declare it.
        assert resp["error"]["code"] == "PERMISSION_DENIED"
        assert resp["error"]["details"] == {"permission": "email.send", "reason": "permission_not_granted"}
        assert [q.op for q in gw.requests] == ["crm/contacts/search"]


def test_step5_refusal_carries_the_reason(project):
    r = project(crm_manifest(["email.send"]), CRM_CODE)
    resp = run(r, request("echo", {"text": "a@example.com"}, permissions=[]))
    assert resp["error"]["details"]["reason"] == "permission_not_granted"


def test_undeclared_dependency_is_refused_locally(project):
    code = CRM_CODE.replace('"crm-lookup"', '"billing-sync"')
    r = project(crm_manifest(["crm.read", "email.send"]), code)
    fake = FakePlatform(contacts=[])
    resp = run(
        r,
        request("echo", {"text": "a@example.com"}, permissions=["crm.read", "email.send"]),
        Services(**fake.services()),
    )
    assert resp["error"]["code"] == "PERMISSION_DENIED"
    assert resp["error"]["details"]["reason"] == "dependency_not_declared"


def test_error_mapping_preserves_code_retryable_and_reason():
    body = {
        "ok": False,
        "error": {
            "code": "PERMISSION_DENIED",
            "message": "over",
            "retryable": False,
            "details": {"reason": "approval_required", "limit": 20, "requested": 25},
        },
    }
    with pytest.raises(E.PermissionDeniedError) as info:
        parse_gateway_response(403, json.dumps(body))
    assert info.value.to_dict() == body["error"]

    def code(status: int, text: str) -> str:
        try:
            parse_gateway_response(status, text)
            return "ok"
        except E.TapaworkerError as exc:
            return f"{exc.code}:{exc.retryable}:{exc.details.get('reason', '')}"

    assert code(407, "Proxy Authentication Required") == "PERMISSION_DENIED:False:token_invalid"
    assert code(413, "too big") == "INVALID_INPUT:False:"
    assert code(412, "") == "CONFIG_MISSING:False:"
    assert code(504, "") == "TIMEOUT:True:"
    assert code(503, "<html>") == "UPSTREAM_ERROR:True:"
    assert code(200, "not json") == "UPSTREAM_ERROR:True:"
    weird = json.dumps({"ok": False, "error": {"code": "WEIRD", "message": "x", "retryable": False}})
    assert code(500, weird) == "UPSTREAM_ERROR:True:"


def test_unreachable_and_hung_proxy(project):
    r = project(crm_manifest(["crm.read", "email.send"]), CRM_CODE)
    services = Services(**gateway_services(PLATFORM_BASE_URL, "http://127.0.0.1:1", "t0ken"))
    resp = run(r, request("echo", {"text": "a@example.com"}, permissions=["crm.read", "email.send"]), services)
    assert resp["error"]["code"] == "UPSTREAM_ERROR" and resp["error"]["retryable"] is True
    assert "t0ken" not in json.dumps(resp)

    class Hang(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            threading.Event().wait(5)

        def log_message(self, *a: Any) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Hang)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        services = Services(**gateway_services(PLATFORM_BASE_URL, f"http://127.0.0.1:{server.server_address[1]}", "t"))
        resp = run(
            r,
            request("echo", {"text": "a@example.com"}, permissions=["crm.read", "email.send"], deadline_in_ms=400),
            services,
        )
        assert resp["error"]["code"] == "TIMEOUT"
    finally:
        server.shutdown()
        server.server_close()


def test_canonical_json_and_idempotency_key():
    assert (
        canonical_json({"b": 1, "a": [{"d": "₹", "c": None}], "e": True}) == '{"a":[{"c":null,"d":"₹"}],"b":1,"e":true}'
    )
    k = idempotency_key(task_id="task", trace_id="tr", invocation_id="inv", op="email/send", body={})
    assert k == idempotency_key(task_id="task", trace_id="x", invocation_id="y", op="email/send", body={})
    assert k != idempotency_key(task_id=None, trace_id="tr", invocation_id="inv", op="email/send", body={})


def test_fake_platform_limits_safe_mode_replay_and_connections():
    fake = FakePlatform(safe_mode=True, connected={"calendar": False})

    async def go() -> None:
        many = [f"p{i}@example.com" for i in range(21)]
        with pytest.raises(E.PermissionDeniedError) as info:
            await fake.handle("email/send", {"to": many, "subject": "s", "text": "t"})
        assert info.value.details == {
            "reason": "approval_required",
            "permission": "email.send",
            "window": "call",
            "limit": 20,
            "requested": 21,
        }
        body = {"to": ["a@example.com"], "cc": ["ops@tapaworker.in"], "subject": "s", "text": "t"}
        first = await fake.handle("email/send", body, idempotency_key="k1")
        assert first["sent"] == 1 and first["captured"] == 1
        assert await fake.handle("email/send", body, idempotency_key="k1") == first
        assert len(fake.emails) == 2 and fake.calls[-1].replayed
        with pytest.raises(E.ConfigMissingError):
            await fake.handle("calendar/availability", {"start_date": "2026-12-07", "end_date": "2026-12-08"})
        with pytest.raises(E.InvalidInputError):
            await fake.handle("email/send", {"to": ["not-an-email"], "subject": "s", "text": "t"})
        approved = FakePlatform(approved=True)
        assert (await approved.handle("email/send", {"to": many, "subject": "s", "text": "t"}))["sent"] == 21

    asyncio.run(go())


def test_runner_builds_fakes_from_mocks_json_only_in_local(tmp_path):
    code = """
from tapaworker import ActionContext, Resource
resource = Resource()

@resource.action("echo")
async def echo(input, ctx: ActionContext):
    return await ctx.crm.contacts.get("c_9")
"""
    write_project(tmp_path, crm_manifest(["crm.read"]), code)
    (tmp_path / "tapaworker.mocks.json").write_text(
        json.dumps({"crm": {"contacts": [{"id": "c_9", "firstname": "Asha"}]}})
    )

    def call(env: str) -> tuple[dict[str, Any], str]:
        req = json.dumps(request("echo", {}, permissions=["crm.read"], env=env))
        p = subprocess.run(  # noqa: S603 - our own interpreter and runner
            [sys.executable, "-m", "tapaworker.runner", "--project", str(tmp_path)],
            input=req,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        return json.loads(p.stdout), p.stderr

    local, stderr = call("local")
    assert local["output"]["id"] == "c_9"
    assert "[tapaworker.mocks.json] crm/contacts/get: ok" in stderr
    prod, _ = call("prod")
    assert prod["error"]["code"] == "UPSTREAM_ERROR"  # no mocks outside env local


def test_spec_platform_and_template_fixtures():
    from tapaworker_testing import run_platform_suite, run_template_suite

    platform = run_platform_suite()
    assert len(platform) >= 30
    assert [r for r in platform if r["status"] != "passed"] == []
    templates = run_template_suite()
    assert len(templates) > 20
    assert [r for r in templates if r["status"] != "passed"] == []
