"""The tapaworker.invoke/1 engine: request -> checks (SPEC §3.1, in order) -> handler -> response."""

from __future__ import annotations

import asyncio
import contextlib
import json
import threading
import time
import traceback
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import httpx
import jsonschema
from pydantic import BaseModel, ValidationError

from . import errors as E
from . import permissions as perms
from ._specdata import json_schema
from .context import (
    ActionContext,
    CalendarProvider,
    Config,
    CRMProvider,
    EmailProvider,
    KnowledgeProvider,
    Logger,
    Redactor,
    ResourceInvoker,
    Secrets,
    Usage,
)
from .workflow import run_steps

if TYPE_CHECKING:
    from .resource import ActionHandler, Resource

INVOKE = "tapaworker.invoke/1"
DESCRIBE = "tapaworker.describe/1"


@dataclass
class Services:
    """What the environment provides to actions. The platform, the runner and test harnesses each fill this in."""

    http_transport: httpx.BaseTransport | httpx.AsyncBaseTransport | None = None
    knowledge: KnowledgeProvider | None = None
    resources: ResourceInvoker | None = None
    log_sink: Callable[[dict[str, Any]], None] | None = None
    crm: CRMProvider | None = None
    email: EmailProvider | None = None
    calendar: CalendarProvider | None = None


def _schema_errors(schema: dict[str, Any], value: Any) -> list[dict[str, str]]:
    validator = jsonschema.Draft202012Validator(schema)
    out = []
    for err in sorted(validator.iter_errors(value), key=lambda e: list(e.absolute_path)):
        path = "".join(f"/{p}" for p in err.absolute_path)
        out.append({"path": path or "/", "message": err.message})
    return out[:20]


def _now_ms() -> int:
    return int(time.time() * 1000)


class _Invocation:
    def __init__(self, resource: Resource | None, services: Services) -> None:
        self.resource = resource
        self.services = services
        self.started = time.monotonic()
        self.redactor = Redactor()
        self.logger = Logger(self.redactor, services.log_sink)
        self.usage = Usage()
        self.metrics: dict[str, float] = {}
        self.invocation_id = "unknown"

    def response(self, *, output: Any = None, error: E.TapaworkerError | None = None) -> dict[str, Any]:
        resp: dict[str, Any] = {"protocol": INVOKE, "invocation_id": self.invocation_id}
        if error is None:
            resp["status"] = "ok"
            resp["output"] = self.redactor.value(output)
        else:
            resp["status"] = "error"
            err = error.to_dict()
            err["message"] = self.redactor.text(err["message"])
            if "details" in err:
                err["details"] = self.redactor.value(err["details"])
            resp["error"] = err
        resp["logs"] = self.redactor.value(self.logger.entries)
        resp["metrics"] = {**self.metrics, "duration_ms": round((time.monotonic() - self.started) * 1000, 3)}
        resp["usage"] = self.usage.to_dict()
        return resp


async def handle_message(
    resource: Resource | None, raw: Any, *, services: Services | None = None, load_error: Exception | None = None
) -> dict[str, Any]:
    """Dispatch one message (describe or invoke). Never raises: every failure becomes an error response."""
    services = services or Services()
    inv = _Invocation(resource, services)
    # 1. parse
    if isinstance(raw, (bytes, bytearray)):
        raw = raw.decode("utf-8", errors="replace")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError as exc:
            return inv.response(error=E.InvalidInputError(f"request is not valid JSON: {exc}"))
    if isinstance(raw, dict) and isinstance(raw.get("invocation_id"), str) and raw["invocation_id"]:
        inv.invocation_id = raw["invocation_id"]
    if isinstance(raw, dict) and raw.get("protocol") == DESCRIBE:
        return _describe(resource, load_error)
    try:
        return await _invoke(inv, raw, load_error)
    except E.TapaworkerError as exc:
        return inv.response(error=exc)
    except Exception as exc:  # defensive: engine bug
        return inv.response(error=E.InternalError(f"runner failure: {type(exc).__name__}"))


def _describe(resource: Resource | None, load_error: Exception | None) -> dict[str, Any]:
    from .errors import ManifestError

    def fail(exc: Exception) -> dict[str, Any]:
        details: dict[str, Any] = {}
        if isinstance(exc, ManifestError):
            details["issues"] = [i.to_dict() if hasattr(i, "to_dict") else str(i) for i in exc.issues]
        code = "MANIFEST_INVALID" if isinstance(exc, ManifestError) else "LOAD_FAILED"
        return {
            "protocol": DESCRIBE,
            "status": "error",
            "error": {"code": code, "message": str(exc).splitlines()[0], "details": details},
        }

    if load_error is not None or resource is None:
        return fail(load_error or RuntimeError("no resource loaded"))
    try:
        return resource.describe()
    except Exception as exc:
        return fail(exc)


async def _invoke(inv: _Invocation, req: Any, load_error: Exception | None) -> dict[str, Any]:
    # 2. protocol + request schema
    if not isinstance(req, dict) or req.get("protocol") != INVOKE:
        got = req.get("protocol") if isinstance(req, dict) else type(req).__name__
        raise E.InvalidInputError(f"unsupported protocol {got!r}; expected {INVOKE!r}")
    problems = _schema_errors(json_schema("invoke-request.schema.json"), req)
    if problems:
        raise E.InvalidInputError("request does not match tapaworker.invoke/1", details={"errors": problems})
    # Secrets are registered for redaction before anything else can echo them.
    for v in (req.get("secrets") or {}).values():
        inv.redactor.add(v)
    if load_error is not None or inv.resource is None:
        raise E.InternalError(
            f"the resource could not be loaded: {str(load_error).splitlines()[0] if load_error else 'no resource'}"
        )
    resource = inv.resource
    manifest = resource.manifest()
    # 3. resource id
    if req["resource"]["id"] != manifest["id"]:
        raise E.NotFoundError(f"this runner serves {manifest['id']!r}, not {req['resource']['id']!r}")
    if req["resource"]["version"] != manifest["version"]:
        inv.logger.warn(
            "requested version differs from the loaded manifest",
            requested=req["resource"]["version"],
            loaded=manifest["version"],
        )
    # 4. action
    actions = {a["id"]: a for a in manifest["actions"]}
    action = actions.get(req["action"])
    if action is None:
        raise E.NotFoundError(f"action {req['action']!r} does not exist", details={"actions": sorted(actions)})
    granted = perms.expand(req["context"]["permissions"])
    # 5. permissions
    missing = sorted(set(action["permissions"]) - granted)
    if missing:
        raise E.PermissionDeniedError(
            f"permission(s) not granted: {', '.join(missing)}",
            details={"missing": missing, "reason": "permission_not_granted"},
        )
    # 6. configuration
    config_values: dict[str, Any] = {}
    for e in manifest["configuration"]["optional"]:
        if not e["secret"] and "default" in e:
            config_values[e["key"]] = e["default"]
    config_values.update(req.get("config") or {})
    secrets_in: dict[str, str] = dict(req.get("secrets") or {})
    absent = []
    for e in manifest["configuration"]["required"]:
        source = secrets_in if e["secret"] else config_values
        if source.get(e["key"]) in (None, ""):
            absent.append(e["key"])
    if absent:
        raise E.ConfigMissingError(f"required configuration missing: {', '.join(absent)}", details={"keys": absent})
    # 7. input
    problems = _schema_errors(action["input_schema"], req["input"])
    if problems:
        raise E.InvalidInputError(
            f"input does not match the input_schema of {action['id']!r}", details={"errors": problems}
        )
    # 8. deadline
    remaining = (req["context"]["deadline_ms"] - _now_ms()) / 1000
    if remaining <= 0:
        raise E.TimeoutError("the request deadline has already passed")
    timeout = min(float(action.get("timeout_seconds") or manifest["execution"]["timeout_seconds"]), remaining)
    deadline = time.monotonic() + timeout

    config = Config(config_values)
    secrets = Secrets(secrets_in, inv.redactor)

    def make_ctx(act: dict[str, Any]) -> ActionContext:
        return ActionContext(
            request=req,
            action=act,
            manifest=manifest,
            granted=granted,
            config=config,
            secrets=secrets,
            logger=inv.logger,
            redactor=inv.redactor,
            deadline_monotonic=deadline,
            usage=inv.usage,
            metrics=inv.metrics,
            transport=inv.services.http_transport,
            knowledge=inv.services.knowledge,
            resources=inv.services.resources,
            crm=inv.services.crm,
            email=inv.services.email,
            calendar=inv.services.calendar,
        )

    ctx = make_ctx(action)

    async def execute() -> Any:
        if manifest["type"] == "workflow" and action["id"] == "run":
            return await _run_workflow(resource, manifest, actions, req, ctx, make_ctx, granted, config)
        return await call_handler(resource.handlers[action["id"]], action, req["input"], ctx)

    # 9. run with timeout
    try:
        output = await asyncio.wait_for(execute(), timeout=timeout)
    except TimeoutError:
        raise E.TimeoutError(f"action {action['id']!r} did not finish within {timeout:.3g}s") from None
    except E.TapaworkerError:
        raise
    except Exception as exc:
        inv.logger.error("unhandled exception", exception=type(exc).__name__)
        if ctx.env == "local" and inv.services.log_sink is not None:  # runner: show the traceback on stderr
            import sys

            sys.stderr.write(inv.redactor.text("".join(traceback.format_exception(exc))))
        details = {"exception": type(exc).__name__, "message": str(exc)} if ctx.env == "local" else None
        raise E.InternalError(f"unhandled error in action {action['id']!r}", details=details) from None
    # 10. output (already validated inside call_handler / for workflows below)
    return inv.response(output=output)


def _to_jsonable(value: Any, action_id: str) -> Any:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json", by_alias=True)
    try:
        return json.loads(json.dumps(value))
    except (TypeError, ValueError) as exc:
        raise E.InvalidOutputError(f"output of {action_id!r} is not JSON-serialisable: {exc}") from None


async def call_handler(handler: ActionHandler, action: dict[str, Any], raw_input: Any, ctx: ActionContext) -> Any:
    """Parse input (Pydantic model if any), run the handler (sync handlers in a thread), validate the output."""
    value: Any = raw_input
    if handler.input_model is not None:
        try:
            value = handler.input_model.model_validate(raw_input)
        except ValidationError as exc:
            errs = [{"path": "/" + "/".join(str(p) for p in e["loc"]), "message": e["msg"]} for e in exc.errors()[:20]]
            raise E.InvalidInputError(
                f"input does not match the model of {action['id']!r}", details={"errors": errs}
            ) from None
    kwargs: dict[str, Any] = {}
    if handler.input_param:
        kwargs[handler.input_param] = value
    if handler.context_param:
        kwargs[handler.context_param] = ctx
    if handler.is_async:
        result = await handler.func(**kwargs)
    else:
        result = await _in_thread(handler.func, kwargs)
    output = _to_jsonable(result, action["id"])
    problems = _schema_errors(action["output_schema"], output)
    if problems:
        raise E.InvalidOutputError(
            f"output of {action['id']!r} does not match its output_schema", details={"errors": problems}
        )
    return output


async def _in_thread(func: Callable[..., Any], kwargs: dict[str, Any]) -> Any:
    """Run a sync handler in a daemon thread, so a timed-out handler never blocks process exit."""
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[Any] = loop.create_future()

    def settle(result: Any, exc: BaseException | None) -> None:
        if fut.done():
            return
        if exc is not None:
            fut.set_exception(exc)
        else:
            fut.set_result(result)

    def target() -> None:
        try:
            r, err = func(**kwargs), None
        except BaseException as exc:  # forwarded to the awaiting coroutine
            r, err = None, exc
        with contextlib.suppress(RuntimeError):  # the invocation already timed out and its loop is closed
            loop.call_soon_threadsafe(settle, r, err)

    threading.Thread(target=target, name="tapaworker-action", daemon=True).start()
    return await fut


async def _run_workflow(
    resource: Resource,
    manifest: dict[str, Any],
    actions: dict[str, dict[str, Any]],
    req: dict[str, Any],
    ctx: ActionContext,
    make_ctx: Callable[[dict[str, Any]], ActionContext],
    granted: frozenset[str],
    config: Config,
) -> Any:
    async def run_local(action_id: str, payload: Any) -> Any:
        act = actions[action_id]
        missing = sorted(set(act["permissions"]) - granted)
        if missing:
            raise E.PermissionDeniedError(f"step action {action_id!r} needs permission(s): {', '.join(missing)}")
        problems = _schema_errors(act["input_schema"], payload)
        if problems:
            raise E.InvalidInputError(
                f"step input for {action_id!r} does not match its input_schema", details={"errors": problems}
            )
        return await call_handler(resource.handlers[action_id], act, payload, make_ctx(act))

    async def run_remote(ref: str, action: str, payload: Any) -> Any:
        return await ctx.resources.invoke(ref, action, payload)

    output = await run_steps(
        manifest=manifest,
        input=req["input"],
        config=config.as_dict(),
        run_local=run_local,
        run_remote=run_remote,
        log=lambda level, msg, **f: ctx.logger.log(level, msg, **f),
    )
    output = _to_jsonable(output, "run")
    problems = _schema_errors(actions["run"]["output_schema"], output)
    if problems:
        raise E.InvalidOutputError(
            "workflow output does not match the output_schema of 'run'", details={"errors": problems}
        )
    return output
