from __future__ import annotations

import asyncio

import pytest
from tapaworker import errors as E
from tapaworker.workflow import ExpressionError, evaluate, render, run_steps

SCOPE = {
    "input": {"name": "Asha", "n": 3, "tags": ["a", "b"]},
    "steps": {"s1": {"status": "ok", "output": {"found": True, "count": 0}}},
    "config": {"cc": "91"},
}


def test_render_keeps_types_for_whole_templates():
    assert render("{{ input.n }}", SCOPE) == 3
    assert render("{{input.tags}}", SCOPE) == ["a", "b"]
    assert render("Hi {{ input.name }} (+{{ config.cc }})", SCOPE) == "Hi Asha (+91)"
    assert render({"x": ["{{ steps.s1.output.found }}", "{{ input.missing }}"]}, SCOPE) == {"x": [True, None]}
    assert render("{{ input.tags.1 }}", SCOPE) == "b"
    assert render("{{ secrets.token }}", SCOPE) == "{{ secrets.token }}"  # secrets are not addressable


@pytest.mark.parametrize(
    ("expr", "value"),
    [
        ("steps.s1.output.found", True),
        ("!steps.s1.output.found", False),
        ("steps.s1.output.count == 0", True),
        ('steps.s1.status == "ok"', True),
        ("input.n >= 3", True),
        ("input.n < 2", False),
        ('input.name != "Asha"', False),
        ("input.missing == null", True),
        ('input.n > "x"', False),
    ],
)
def test_evaluate(expr, value):
    assert evaluate(expr, SCOPE) is value


@pytest.mark.parametrize("expr", ["__import__('os')", "input.n +1", "steps.s1.output.found and true", "1 == 1 == 1"])
def test_evaluate_rejects_code(expr):
    with pytest.raises(ExpressionError):
        evaluate(expr, SCOPE)


def _manifest(steps, retries=None):
    return {"steps": steps, "execution": {"retries": retries or {"max": 0, "backoff": "none"}}}


def test_run_steps_when_continue_and_retry():
    calls = []

    async def local(aid, payload):
        calls.append(aid)
        if aid == "flaky" and calls.count("flaky") < 2:
            raise E.UpstreamError("try again")
        return {"aid": aid, **payload}

    async def remote(ref, action, payload):
        raise E.UpstreamError("down")

    steps = [
        {"id": "a", "uses": "action:first", "with": {"v": "{{ input.v }}"}},
        {"id": "b", "uses": "dep-res@^1.0.0#x", "on_error": "continue"},
        {"id": "c", "uses": "action:skipped", "when": 'steps.b.status == "ok"'},
        {"id": "d", "uses": "action:flaky", "on_error": "retry"},
    ]
    out = asyncio.run(
        run_steps(
            manifest=_manifest(steps, {"max": 2, "backoff": "none"}),
            input={"v": 1},
            config={},
            run_local=local,
            run_remote=remote,
            log=lambda *a, **k: None,
        )
    )
    assert out == {"aid": "flaky"}
    assert calls == ["first", "flaky", "flaky"]


def test_run_steps_fail_stops():
    async def local(aid, payload):
        raise E.NotFoundError("nope")

    with pytest.raises(E.NotFoundError):
        asyncio.run(
            run_steps(
                manifest=_manifest([{"id": "a", "uses": "action:x"}]),
                input={},
                config={},
                run_local=local,
                run_remote=local,
                log=lambda *a, **k: None,
            )
        )
