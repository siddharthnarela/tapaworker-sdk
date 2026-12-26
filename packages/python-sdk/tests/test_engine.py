"""The invocation engine (SPEC §3): order of checks, handlers, models, timeouts, redaction."""

from __future__ import annotations

import asyncio

import pytest
from conftest import action, base_manifest, request
from pydantic import BaseModel
from tapaworker import ManifestError, Resource
from tapaworker.invoke import handle_message

ECHO = """
from tapaworker import ActionContext, Resource
resource = Resource()

@resource.action("echo")
def echo(input, ctx: ActionContext):
    ctx.logger.info("echo", text=input.get("text"))
    return {"text": input.get("text"), "perms": sorted(ctx.permissions), "config": ctx.config.as_dict()}
"""


def run(resource, req):
    return asyncio.run(handle_message(resource, req))


def test_ok_response_shape(project):
    r = project(base_manifest(), ECHO)
    resp = run(r, request("echo", {"text": "hi"}))
    assert resp["status"] == "ok"
    assert resp["output"]["text"] == "hi"
    assert resp["logs"][0]["fields"] == {"text": "hi"}
    assert resp["metrics"]["duration_ms"] >= 0
    assert resp["usage"] == {"external_calls": 0}


def test_check_order_permission_before_config_before_input(project):
    m = base_manifest(
        permissions=["knowledge.read"],
        configuration={"required": [{"key": "token", "description": "t", "secret": True}]},
        actions=[action("echo", permissions=["knowledge.read"], side_effects="read")],
    )
    r = project(m, ECHO)
    bad_input = "not an object"
    assert run(r, request("echo", bad_input))["error"]["code"] == "PERMISSION_DENIED"
    assert run(r, request("echo", bad_input, permissions=["knowledge.read"]))["error"]["code"] == "CONFIG_MISSING"
    resp = run(r, request("echo", bad_input, permissions=["knowledge.read"], secrets={"token": "abcd"}))
    assert resp["error"]["code"] == "INVALID_INPUT"
    assert resp["error"]["details"]["errors"][0]["path"] == "/"


def test_implied_permissions_and_action_intersection(project):
    m = base_manifest(
        permissions=["crm.read", "crm.write"],
        actions=[
            action("echo", permissions=["crm.write"], side_effects="write"),
            action("other", permissions=["crm.read"], side_effects="read"),
        ],
    )
    code = ECHO + "\n@resource.action('other')\ndef other(input):\n    return {}\n"
    r = project(m, code)
    # crm.write implies crm.read; the action sees only what it declares (expanded) ∩ granted.
    out = run(r, request("echo", {}, permissions=["crm.write", "knowledge.read"]))["output"]
    assert out["perms"] == ["crm.read", "crm.write"]


def test_config_defaults_and_overrides(project):
    m = base_manifest(configuration={"optional": [{"key": "units", "description": "u", "default": "metric"}]})
    r = project(m, ECHO)
    assert run(r, request("echo"))["output"]["config"] == {"units": "metric"}
    assert run(r, request("echo", config={"units": "imperial"}))["output"]["config"] == {"units": "imperial"}


PYD = """
from pydantic import BaseModel, field_validator
from tapaworker import Resource
resource = Resource()

class In(BaseModel):
    text: str

    @field_validator("text")
    @classmethod
    def no_shouting(cls, v):
        if v.isupper():
            raise ValueError("no shouting")
        return v

class Out(BaseModel):
    length: int

@resource.action("echo")
async def echo(input: In) -> Out:
    return Out(length=len(input.text))
"""


def test_pydantic_models(project):
    m = base_manifest(
        actions=[
            action(
                "echo",
                output_schema={"type": "object", "properties": {"length": {"type": "integer"}}, "required": ["length"]},
            )
        ]
    )
    r = project(m, PYD)
    assert run(r, request("echo", {"text": "abc"}))["output"] == {"length": 3}
    resp = run(r, request("echo", {"text": "ABC"}))
    assert resp["error"]["code"] == "INVALID_INPUT"
    assert "no shouting" in resp["error"]["details"]["errors"][0]["message"]


def test_output_validation_and_serialisation(project):
    code = """
from tapaworker import Resource
resource = Resource()

@resource.action("echo")
def echo(input):
    return {"when": object()}
"""
    m = base_manifest(actions=[action("echo")])
    assert run(project(m, code), request("echo"))["error"]["code"] == "INVALID_OUTPUT"


def test_a_background_action_gets_its_full_15_minutes(project):
    code = """
from tapaworker import Resource
resource = Resource()

@resource.action("report")
def report(input, ctx):
    return {"ms": ctx.remaining_ms()}
"""
    m = base_manifest(
        schema_version="1.12",
        execution={"timeout_seconds": 900},
        actions=[action("report", timeout_seconds=900, background=True)],
    )
    resp = run(project(m, code), request("report", deadline_in_ms=3_600_000))
    assert resp["status"] == "ok", resp
    assert 890_000 < resp["output"]["ms"] <= 900_000


def test_sync_handler_timeout_does_not_block(project):
    code = """
import time
from tapaworker import Resource
resource = Resource()

@resource.action("echo")
def echo(input):
    time.sleep(5)
    return {}
"""
    m = base_manifest(actions=[action("echo", timeout_seconds=1)])
    resp = run(project(m, code), request("echo"))
    assert resp["error"]["code"] == "TIMEOUT"
    assert resp["error"]["retryable"] is True
    assert resp["metrics"]["duration_ms"] < 2500


def test_secrets_redacted_everywhere(project):
    code = """
from tapaworker import Resource, UpstreamError
resource = Resource()

@resource.action("echo")
def echo(input, ctx):
    s = ctx.secrets.require("token")
    ctx.logger.warn(f"token {s}", token=s, nested={"list": [s]})
    raise UpstreamError(f"failed with {s}", details={"sent": s})
"""
    m = base_manifest(configuration={"required": [{"key": "token", "description": "t", "secret": True}]})
    resp = run(project(m, code), request("echo", secrets={"token": "supersecret-123"}))
    assert "supersecret-123" not in str(resp)
    assert resp["error"]["message"] == "failed with [REDACTED]"
    assert resp["logs"][0]["fields"] == {"token": "[REDACTED]", "nested": {"list": ["[REDACTED]"]}}


def test_internal_details_only_in_local(project):
    code = """
from tapaworker import Resource
resource = Resource()

@resource.action("echo")
def echo(input):
    raise KeyError("missing-thing")
"""
    r = project(base_manifest(), code)
    local = run(r, request("echo"))["error"]
    prod = run(r, request("echo", env="prod"))["error"]
    assert local["code"] == prod["code"] == "INTERNAL"
    assert local["details"]["exception"] == "KeyError"
    assert "details" not in prod and "missing-thing" not in prod["message"]


def test_version_mismatch_is_a_warning(project):
    r = project(base_manifest(), ECHO)
    req = request("echo")
    req["resource"]["version"] = "9.9.9"
    resp = run(r, req)
    assert resp["status"] == "ok"
    assert resp["logs"][0]["level"] == "warn"


def test_describe_and_load_errors(project):
    r = project(base_manifest(), ECHO)
    d = run(r, {"protocol": "tapaworker.describe/1"})
    assert d["status"] == "ok" and d["sdk"]["language"] == "python"
    failed = asyncio.run(
        handle_message(None, {"protocol": "tapaworker.describe/1"}, load_error=ManifestError("bad", ["x"]))
    )
    assert failed["status"] == "error" and failed["error"]["code"] == "MANIFEST_INVALID"
    inv = asyncio.run(handle_message(None, request("echo"), load_error=RuntimeError("import failed")))
    assert inv["error"]["code"] == "INTERNAL"


def test_handler_registration_is_checked(project):
    with pytest.raises(ManifestError) as exc:
        project(base_manifest(actions=[action("echo"), action("missing")]), ECHO)
    assert [i.code for i in exc.value.issues] == ["handler_missing"]
    extra = ECHO + "\n@resource.action('ghost')\ndef ghost(input):\n    return {}\n"
    with pytest.raises(ManifestError) as exc:
        project(base_manifest(), extra)
    assert [i.code for i in exc.value.issues] == ["handler_undeclared"]


def test_manifest_first_rejects_decorator_metadata():
    r = Resource()
    with pytest.raises(ManifestError, match=r"belongs in tapaworker\.resource\.yaml"):
        r.action("echo", description="nope")(lambda input: {})


class DoubleIn(BaseModel):
    n: int


class DoubleOut(BaseModel):
    double: int


def test_code_first_resource():
    r = Resource.create(
        id="doubler",
        name="Doubler",
        description="Doubles a number for testing.",
        version="0.1.0",
        author="Tests",
        license="MIT",
    )

    @r.action("double", description="Doubles n and returns it.")
    def double(input: DoubleIn) -> DoubleOut:
        return DoubleOut(double=input.n * 2)

    manifest = r.manifest()
    assert manifest["actions"][0]["input_schema"]["properties"]["n"]["type"] == "integer"
    assert "id: doubler" in r.to_yaml()
    req = request("double", {"n": 4}, resource_id="doubler")
    assert r.handle_sync(req)["output"] == {"double": 8}
