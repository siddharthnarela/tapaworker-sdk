"""The conformance resource for the Python SDK. Behaviour is defined in spec/conformance/README.md."""

from __future__ import annotations

import asyncio
from typing import Any

from tapaworker import ActionContext, Resource
from tapaworker.errors import error_for_code

resource = Resource()


@resource.action("echo")
def echo(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    message = " ".join([input["message"]] * input.get("repeat", 1))
    return {"message": message, "length": len(message), "greeting": ctx.config.require("greeting")}


@resource.action("fail")
def fail(input: dict[str, Any]) -> dict[str, Any]:
    raise error_for_code(input["code"])(input["message"])


@resource.action("bad_output")
def bad_output(input: dict[str, Any]) -> dict[str, Any]:
    return {"ok": "yes"}


@resource.action("sleep")
async def sleep(input: dict[str, Any]) -> dict[str, Any]:
    await asyncio.sleep(input["ms"] / 1000)
    return {"slept_ms": input["ms"]}


@resource.action("use_secret")
def use_secret(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    token = ctx.secrets.require("api_token")
    ctx.logger.info("using token " + token)
    return {"echo": "token=" + token}


@resource.action("crash")
def crash(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    raise RuntimeError("boom " + str(ctx.secrets.get("api_token")))


@resource.action("fetch")
async def fetch(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    resp = await ctx.fetch(input["url"], method=input.get("method", "GET"), raise_for_status=False)
    return {"status": resp.status_code}
