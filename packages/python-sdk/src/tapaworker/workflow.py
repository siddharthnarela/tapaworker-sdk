"""Workflow execution: `{{ }}` templates in `with`, the `when` expression language, and the step runner (SPEC §2.7).

Nothing is ever evaluated as code: references are dotted paths into {input, steps, config}; literals are JSON.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Awaitable, Callable
from typing import Any

from . import errors as E
from .retry import backoff_delays

_REF = r"(?:input|steps|config)(?:\.[A-Za-z0-9_\-]+)*"
# Any `{{ ... }}` is a template; references outside input/steps/config (secrets included) resolve to None.
_TEMPLATE = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")
_OPERAND = r'"(?:[^"\\]|\\.)*"|[^\s=!<>]+'
_EXPR = re.compile(
    r"^\s*(?P<neg>!)?\s*(?P<left>" + _OPERAND + r")\s*(?:(?P<op>==|!=|>=|<=|>|<)\s*(?P<right>" + _OPERAND + r"))?\s*$"
)
_REF_FULL = re.compile(r"^" + _REF + r"$")


class ExpressionError(ValueError):
    pass


def resolve_ref(ref: str, scope: dict[str, Any]) -> Any:
    """`steps.lookup.output.items.0.name` -> value, or None when any segment is missing.

    Only `input.*`, `config.*`, `steps.<id>.output.*` and `steps.<id>.status` are addressable (spec
    conformance/workflow/templates.json); anything else, secrets included, is None.
    """
    parts = ref.strip().split(".")
    if parts[0] not in ("input", "steps", "config"):
        return None
    if parts[0] == "steps" and (
        len(parts) < 3 or parts[2] not in ("output", "status") or (parts[2] == "status" and len(parts) > 3)
    ):
        return None
    cur: Any = scope
    for part in parts:
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit():
            idx = int(part)
            cur = cur[idx] if idx < len(cur) else None
        else:
            return None
        if cur is None:
            return None
    return cur


def render(value: Any, scope: dict[str, Any]) -> Any:
    """Render templates inside a `with` value."""
    if isinstance(value, str):
        whole = _TEMPLATE.fullmatch(value.strip())
        if whole:
            return resolve_ref(whole.group(1), scope)

        def sub(m: re.Match[str]) -> str:
            v = resolve_ref(m.group(1), scope)
            if v is None:
                return ""
            return v if isinstance(v, str) else json.dumps(v)

        return _TEMPLATE.sub(sub, value)
    if isinstance(value, dict):
        return {k: render(v, scope) for k, v in value.items()}
    if isinstance(value, list):
        return [render(v, scope) for v in value]
    return value


def _operand(token: str, scope: dict[str, Any]) -> Any:
    if _REF_FULL.match(token):
        return resolve_ref(token, scope)
    try:
        return json.loads(token)
    except ValueError:
        raise ExpressionError(f"{token!r} is neither a reference (input./steps./config.) nor a JSON literal") from None


def evaluate(expr: str, scope: dict[str, Any]) -> bool:
    """Evaluate a `when` expression."""
    m = _EXPR.match(expr)
    if not m:
        raise ExpressionError(f"cannot parse expression {expr!r}")
    left = _operand(m["left"], scope)
    if m["op"] is None:
        result = bool(left)
    else:
        right = _operand(m["right"], scope)
        op = m["op"]
        try:
            result = {
                "==": lambda: left == right,
                "!=": lambda: left != right,
                ">": lambda: left > right,
                ">=": lambda: left >= right,
                "<": lambda: left < right,
                "<=": lambda: left <= right,
            }[op]()
        except TypeError:
            result = False
    return not result if m["neg"] else bool(result)


StepRunner = Callable[[str, Any], Awaitable[Any]]


async def run_steps(
    *,
    manifest: dict[str, Any],
    input: Any,
    config: dict[str, Any],
    run_local: StepRunner,
    run_remote: Callable[[str, str, Any], Awaitable[Any]],
    log: Callable[..., None],
) -> Any:
    """Execute the workflow's steps; returns the output of the last step whose status is ok."""
    scope: dict[str, Any] = {"input": input, "steps": {}, "config": config}
    retries = (manifest.get("execution") or {}).get("retries") or {}
    last_ok: Any = None
    any_ok = False
    for step in manifest.get("steps") or []:
        sid = step["id"]
        when = step.get("when")
        if when:
            try:
                go = evaluate(when, scope)
            except ExpressionError as exc:
                raise E.InternalError(f"step {sid!r}: invalid when expression: {exc}") from None
            if not go:
                scope["steps"][sid] = {"status": "skipped", "output": None}
                log("debug", "workflow step skipped", step=sid)
                continue
        payload = render(step.get("with") or {}, scope)
        uses: str = step["uses"]
        on_error = step.get("on_error", "fail")
        attempts = 1 + (int(retries.get("max", 0)) if on_error == "retry" else 0)
        delays = list(backoff_delays(attempts, backoff=retries.get("backoff", "exponential")))
        error: E.TapaworkerError | None = None
        for attempt in range(attempts):
            try:
                if uses.startswith("action:"):
                    output = await run_local(uses.split(":", 1)[1], payload)
                else:
                    ref, action = uses.rsplit("#", 1)
                    output = await run_remote(ref, action, payload)
                error = None
                break
            except E.TapaworkerError as exc:
                error = exc
                if attempt < attempts - 1:
                    log("warn", "workflow step failed; retrying", step=sid, code=exc.code)
                    await asyncio.sleep(delays[attempt])
        if error is None:
            scope["steps"][sid] = {"status": "ok", "output": output}
            last_ok, any_ok = output, True
            log("debug", "workflow step ok", step=sid)
            continue
        scope["steps"][sid] = {"status": "error", "output": None, "error": error.to_dict()}
        log("warn", "workflow step failed", step=sid, code=error.code)
        if on_error != "continue":
            raise error
    return last_ok if any_ok else {}
