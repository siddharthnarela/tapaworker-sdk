"""Spec 1.1 conformance: the platform fixtures (spec/conformance/platform/*.json) against the Python gateway client
over a real socket, and the workflow template cases (spec/conformance/workflow/templates.json)."""

from __future__ import annotations

import asyncio
import base64
import json
import time
from collections.abc import Callable
from importlib import resources as ilr
from pathlib import Path
from typing import Any

from tapaworker import errors as E
from tapaworker import permissions as perms
from tapaworker.context import ActionContext, Config, Logger, Redactor, Secrets, Usage
from tapaworker.platform import PLATFORM_BASE_URL, gateway_services
from tapaworker.workflow import render

from .fakes import FakeGateway, GatewayRequest

CONFORMANCE_TOKEN = "tok_conformance"  # noqa: S105 - the fixtures' fake egress token


def _bundled(kind: str) -> Path:
    return Path(str(ilr.files("tapaworker_testing").joinpath("_conformance", kind)))


def load_platform_fixtures(directory: str | Path | None = None) -> list[dict[str, Any]]:
    """The platform fixtures from `directory`, or the copies bundled with this package."""
    root = Path(directory) if directory else _bundled("platform")
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(root.glob("*.json"))]


def load_template_fixtures(file: str | Path | None = None) -> dict[str, Any]:
    path = Path(file) if file else _bundled("workflow") / "templates.json"
    data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return data


def fixture_context(fixture: dict[str, Any], services: dict[str, Any]) -> ActionContext:
    """An ActionContext as the fixture describes: granted / declared permissions, ids, dependencies."""
    c = fixture["context"]
    request = {
        "invocation_id": c["invocation_id"],
        "context": {
            "workspace_id": "ws_conformance",
            "worker_id": "wkr_conformance",
            "task_id": c.get("task_id"),
            "trace_id": c["trace_id"],
            "permissions": list(c["granted"]),
            "locale": "en-IN",
            "timezone": "Asia/Kolkata",
            "env": "local",
            "deadline_ms": int(time.time() * 1000) + 30_000,
        },
    }
    manifest: dict[str, Any] = {"id": "platform-conformance", "version": "1.0.0", "network": {"allow": []}}
    if "dependencies" in c:
        manifest["dependencies"] = {"resources": list(c["dependencies"])}
    redactor = Redactor()
    return ActionContext(
        request=request,
        action={"id": "conformance", "permissions": list(c["declared"])},
        manifest=manifest,
        granted=perms.expand(c["granted"]),
        config=Config({}),
        secrets=Secrets({}, redactor),
        logger=Logger(redactor),
        redactor=redactor,
        deadline_monotonic=time.monotonic() + 30,
        usage=Usage(),
        metrics={},
        **services,
    )


async def call_capability(ctx: ActionContext, call: str, a: dict[str, Any]) -> Any:
    """Call the capability a fixture names, with wire-named args (spec/conformance/README.md)."""
    if call == "knowledge.search":
        hits = await ctx.knowledge.search(a["query"], limit=a.get("limit", 5), filters=a.get("filters"))
        return [
            {"id": h.id, "text": h.text, "score": h.score, "title": h.title, "source": h.source, "metadata": h.metadata}
            for h in hits
        ]
    if call == "knowledge.add_document":
        return await ctx.knowledge.add_document(
            a["title"], a["text"], mime=a.get("mime"), source_ref=a.get("source_ref")
        )
    if call == "knowledge.delete_document":
        return await ctx.knowledge.delete_document(a["document_id"])
    if call == "crm.contacts.search":
        return await ctx.crm.contacts.search(**a)
    if call == "crm.contacts.get":
        return await ctx.crm.contacts.get(a["id"])
    if call == "crm.contacts.upsert":
        return await ctx.crm.contacts.upsert(a["records"])
    if call == "crm.notes.create":
        return await ctx.crm.notes.create(a["contact_id"], a["body"])
    if call == "email.send":
        return await ctx.email.send(
            a["to"], a["subject"], a["text"], cc=a.get("cc"), html=a.get("html"), reply_to=a.get("reply_to")
        )
    if call == "calendar.availability":
        return await ctx.calendar.availability(a["start_date"], a["end_date"], time_zone=a.get("time_zone"))
    if call == "calendar.bookings.create":
        return await ctx.calendar.bookings.create(a["start"], a["attendee"], notes=a.get("notes"))
    if call == "calendar.bookings.cancel":
        return await ctx.calendar.bookings.cancel(a["uid"], a.get("reason"))
    if call == "resources.invoke":
        return await ctx.resources.invoke(a["ref"], a["action"], a.get("input"))
    raise ValueError(f"unknown capability {call}")


def _canned(fixture: dict[str, Any]) -> Callable[[GatewayRequest], tuple[int, Any, str]]:
    g = fixture["gateway"]

    def respond(_req: GatewayRequest) -> tuple[int, Any, str]:
        if "raw" in g:
            return int(g["status"]), str(g["raw"]), str(g.get("content_type", "text/plain"))
        return int(g["status"]), g.get("body"), "application/json"

    return respond


def check_platform_fixture(fixture: dict[str, Any]) -> list[str]:
    """Run one platform fixture; returns the problems (empty when it passes)."""
    problems: list[str] = []
    with FakeGateway(token=CONFORMANCE_TOKEN, respond=_canned(fixture)) as gw:
        services = gateway_services(PLATFORM_BASE_URL, gw.proxy_url, CONFORMANCE_TOKEN)
        ctx = fixture_context(fixture, services)
        result: Any = None
        error: BaseException | None = None
        try:
            result = asyncio.run(call_capability(ctx, fixture["call"], fixture["args"]))
        except Exception as exc:
            error = exc
        exp = fixture["expect"]
        if exp["request"] is None:
            if gw.requests:
                problems.append(f"expected no request, the proxy received {len(gw.requests)}")
        elif len(gw.requests) != 1:
            problems.append(f"expected exactly one request, got {len(gw.requests)}")
        else:
            r, want = gw.requests[0], exp["request"]
            auth = "Basic " + base64.b64encode(f"tw:{CONFORMANCE_TOKEN}".encode()).decode()
            if r.target != f"{PLATFORM_BASE_URL}/{want['op']}":
                problems.append(f"target {r.target}, expected {PLATFORM_BASE_URL}/{want['op']} (absolute form)")
            if r.headers.get("proxy-authorization") != auth:
                problems.append("Proxy-Authorization is not Basic tw:<token>")
            if not r.headers.get("content-type", "").startswith("application/json"):
                problems.append(f"content-type {r.headers.get('content-type')}")
            if "content-length" not in r.headers or "transfer-encoding" in r.headers:
                problems.append("body must be sent with Content-Length, not chunked")
            if r.body != want["body"]:
                problems.append(f"body {r.text}, expected {json.dumps(want['body'])}")
            if r.headers.get("idempotency-key") != want["idempotency_key"]:
                problems.append(
                    f"Idempotency-Key {r.headers.get('idempotency-key')}, expected {want['idempotency_key']}"
                )
            if r.headers.get("x-tapaworker-trace") != want["trace"]:
                problems.append(f"X-Tapaworker-Trace {r.headers.get('x-tapaworker-trace')}")
        if "error" in exp:
            want_err = exp["error"]
            if not isinstance(error, E.TapaworkerError):
                problems.append(f"expected {want_err['code']}, got {error!r} / result {result!r}")
            else:
                if error.code != want_err["code"]:
                    problems.append(f"code {error.code}, expected {want_err['code']} ({error.message})")
                if "retryable" in want_err and error.retryable != want_err["retryable"]:
                    problems.append(f"retryable {error.retryable}")
                for k, v in (want_err.get("details") or {}).items():
                    if error.details.get(k) != v:
                        problems.append(f"details.{k}: {error.details.get(k)!r}, expected {v!r}")
        elif error is not None:
            problems.append(f"unexpected error {error!r}")
        elif result != exp.get("result"):
            problems.append(f"result {json.dumps(result)}, expected {json.dumps(exp.get('result'))}")
    return problems


def run_platform_suite(directory: str | Path | None = None) -> list[dict[str, Any]]:
    """Every platform fixture: [{name, status: passed|failed, message}]."""
    out = []
    for f in load_platform_fixtures(directory):
        problems = check_platform_fixture(f)
        out.append({"name": f["name"], "status": "failed" if problems else "passed", "message": "; ".join(problems)})
    return out


def run_template_suite(file: str | Path | None = None) -> list[dict[str, Any]]:
    """Every workflow template case against tapaworker.workflow.render: [{name, status, message}]."""
    fx = load_template_fixtures(file)
    out = []
    for case in fx["cases"]:
        try:
            got = render(case["with"], fx["scope"])
            ok = json.dumps(got, sort_keys=True) == json.dumps(case["expect"], sort_keys=True)
            msg = "" if ok else f"got {json.dumps(got)}, expected {json.dumps(case['expect'])}"
        except Exception as exc:
            ok, msg = False, f"raised {exc!r}"
        out.append({"name": case["name"], "status": "passed" if ok else "failed", "message": msg})
    return out
