"""Run the spec's conformance fixtures (spec/conformance) against a project, through the real runner protocol."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from importlib import resources as ilr
from pathlib import Path
from typing import Any

import jsonschema
from tapaworker._specdata import json_schema
from tapaworker.manifest import load_manifest_file, validate_manifest

_NOW = re.compile(r"^\$NOW([+-])(\d+)$")
CONFORMANCE_VALUE = "conformance-value"


@dataclass
class FixtureResult:
    name: str
    passed: bool
    skipped: bool = False
    failures: list[str] = field(default_factory=list)
    response: dict[str, Any] | None = None
    stderr: str = ""


def bundled_generic_fixtures() -> list[dict[str, Any]]:
    """The generic invoke fixtures shipped with this package (copies of spec/conformance/invoke/generic)."""
    root = ilr.files("tapaworker_testing").joinpath("_conformance", "generic")
    return [
        json.loads(p.read_text(encoding="utf-8"))
        for p in sorted(root.iterdir(), key=lambda p: p.name)
        if p.name.endswith(".json")
    ]


def load_fixtures(directory: str | Path) -> list[dict[str, Any]]:
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(Path(directory).glob("*.json"))]


def _tokens(manifest: dict[str, Any]) -> dict[str, Any]:
    actions = manifest.get("actions") or []
    cfg = manifest.get("configuration") or {}
    required = cfg.get("required") or []
    return {
        "$RESOURCE_ID": manifest.get("id"),
        "$RESOURCE_VERSION": manifest.get("version"),
        "$FIRST_ACTION": actions[0]["id"] if actions else None,
        "$PERMISSIONED_ACTION": next((a["id"] for a in actions if a.get("permissions")), None),
        "$ALL_PERMISSIONS": list(manifest.get("permissions") or []),
        "$REQUIRED_CONFIG": {e["key"]: CONFORMANCE_VALUE for e in required if not e.get("secret")},
        "$REQUIRED_SECRETS": {e["key"]: CONFORMANCE_VALUE for e in required if e.get("secret")},
    }


def substitute(value: Any, manifest: dict[str, Any]) -> Any:
    """Replace substitution tokens (conformance/README.md) in a fixture value."""
    tokens = _tokens(manifest)

    def walk(v: Any) -> Any:
        if isinstance(v, str):
            if v in tokens:
                return tokens[v]
            m = _NOW.match(v)
            if m:
                delta = int(m.group(2))
                return int(time.time() * 1000) + (delta if m.group(1) == "+" else -delta)
            return v
        if isinstance(v, dict):
            return {k: walk(x) for k, x in v.items()}
        if isinstance(v, list):
            return [walk(x) for x in v]
        return v

    return walk(value)


def _skip_reason(fixture: dict[str, Any], manifest: dict[str, Any]) -> str | None:
    req = fixture.get("requires") or []
    actions = manifest.get("actions") or []
    if "actions" in req and not actions:
        return "project has no actions"
    if "permissioned_action" in req and not any(a.get("permissions") for a in actions):
        return "project has no action with permissions"
    return None


def call_runner(
    project_dir: str | Path, stdin: str, *, python: str | None = None, timeout: float = 60
) -> tuple[str, str, int]:
    proc = subprocess.run(  # noqa: S603 - fixed argv: the SDK runner
        [python or sys.executable, "-m", "tapaworker.runner", "--project", str(project_dir)],
        input=stdin,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return proc.stdout, proc.stderr, proc.returncode


def check_response(
    expect: dict[str, Any], stdout: str, manifest: dict[str, Any], *, describe: bool
) -> tuple[list[str], dict[str, Any] | None]:
    failures: list[str] = []
    lines = [ln for ln in stdout.splitlines() if ln.strip()]
    if len(lines) != 1:
        return [f"stdout must hold exactly one JSON line, got {len(lines)}"], None
    try:
        resp = json.loads(lines[0])
    except ValueError as exc:
        return [f"stdout is not JSON: {exc}"], None
    if describe:
        schema = json_schema("describe.schema.json")
        schema = {**schema["$defs"]["response"], "$defs": schema["$defs"]}
    else:
        schema = json_schema("invoke-response.schema.json")
    for err in jsonschema.Draft202012Validator(schema).iter_errors(resp):
        failures.append(f"response schema: {err.message}")
    expect = substitute(expect, manifest)
    for key in ("status", "invocation_id", "protocol"):
        if key in expect and resp.get(key) != expect[key]:
            failures.append(f"{key}: expected {expect[key]!r}, got {resp.get(key)!r}")
    if "error" in expect:
        got = resp.get("error") or {}
        for k, v in expect["error"].items():
            if got.get(k) != v:
                failures.append(f"error.{k}: expected {v!r}, got {got.get(k)!r} ({got.get('message', '')})")
    if "output" in expect and resp.get("output") != expect["output"]:
        failures.append(f"output: expected {expect['output']!r}, got {resp.get('output')!r}")
    if "manifest" in expect:
        got_m = resp.get("manifest") or {}
        for k, v in expect["manifest"].items():
            if got_m.get(k) != v:
                failures.append(f"manifest.{k}: expected {v!r}, got {got_m.get(k)!r}")
    if expect.get("inline_schemas"):
        for a in (resp.get("manifest") or {}).get("actions") or []:
            for key in ("input_schema", "output_schema"):
                if not isinstance(a.get(key), dict):
                    failures.append(f"describe: {a.get('id')}.{key} is not inlined")
    for s in expect.get("not_contains") or []:
        if s in stdout:
            failures.append(f"response contains forbidden text {s[:6]}…")
    if "min_logs" in expect and len(resp.get("logs") or []) < expect["min_logs"]:
        failures.append(f"expected at least {expect['min_logs']} log entries")
    if "usage_external_calls" in expect:
        calls = (resp.get("usage") or {}).get("external_calls")
        if calls not in (None, expect["usage_external_calls"]):
            failures.append(f"usage.external_calls: expected {expect['usage_external_calls']}, got {calls}")
    return failures, resp


def run_fixture(
    fixture: dict[str, Any], project_dir: str | Path, manifest: dict[str, Any], *, python: str | None = None
) -> FixtureResult:
    name = fixture["name"]
    reason = _skip_reason(fixture, manifest)
    if reason:
        return FixtureResult(name, passed=True, skipped=True, failures=[reason])
    if "raw_stdin" in fixture:
        stdin = fixture["raw_stdin"]
        describe = False
    else:
        request = substitute(fixture["request"], manifest)
        stdin = json.dumps(request)
        describe = request.get("protocol") == "tapaworker.describe/1"
    try:
        stdout, stderr, code = call_runner(project_dir, stdin, python=python)
    except subprocess.TimeoutExpired:
        return FixtureResult(name, passed=False, failures=["runner timed out"])
    failures, resp = check_response(fixture["expect"], stdout, manifest, describe=describe)
    if code != 0:
        failures.append(f"runner exit code {code}")
    return FixtureResult(name, passed=not failures, failures=failures, response=resp, stderr=stderr[-2000:])


def run_suite(
    project_dir: str | Path, fixtures: list[dict[str, Any]] | None = None, *, python: str | None = None
) -> list[FixtureResult]:
    """Run fixtures (default: the generic suite) against a project via `python -m tapaworker.runner`."""
    manifest = load_manifest_file(Path(project_dir) / "tapaworker.resource.yaml")
    return [
        run_fixture(f, project_dir, manifest, python=python)
        for f in (fixtures if fixtures is not None else bundled_generic_fixtures())
    ]


def check_manifest_fixtures(manifests_dir: str | Path) -> list[FixtureResult]:
    """spec/conformance/manifests: valid/ must pass; invalid/ must report their `# expected_error:` code."""
    root = Path(manifests_dir)
    results = []
    for f in sorted((root / "valid").glob("*.yaml")):
        r = validate_manifest(load_manifest_file(f))
        results.append(FixtureResult(f"valid/{f.name}", r.ok, failures=[str(e) for e in r.errors]))
    for f in sorted((root / "invalid").glob("*.yaml")):
        m = re.search(r"^#\s*expected_error:\s*(\S+)", f.read_text(encoding="utf-8"), re.M)
        if not m:
            results.append(FixtureResult(f"invalid/{f.name}", False, failures=["no expected_error comment"]))
            continue
        r = validate_manifest(load_manifest_file(f))
        ok = m.group(1) in r.codes
        results.append(
            FixtureResult(f"invalid/{f.name}", ok, failures=[] if ok else [f"expected {m.group(1)}, got {r.codes}"])
        )
    return results
