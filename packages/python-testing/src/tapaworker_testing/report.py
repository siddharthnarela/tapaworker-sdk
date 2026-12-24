"""The standard test report (spec/artifact.md "test-results.json") and its human summary."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import jsonschema
from tapaworker import Resource, load_project
from tapaworker import __version__ as sdk_version
from tapaworker.manifest import MANIFEST_FILENAME, load_manifest_file, validate_manifest
from tapaworker.permissions import vocabulary
from tapaworker.resource import model_schema, output_model_schema

from .conformance import bundled_generic_fixtures, run_suite
from .harness import ResourceHarness

SECTIONS = (
    "Manifest Validation",
    "Action Registration",
    "Input Validation",
    "Output Validation",
    "Permission Validation",
    "Security Checks",
    "Execution Tests",
)
_PERMISSION_CODES = {
    "unknown_permission",
    "permissions_mismatch",
    "network_allow_required",
    "side_effects_understated",
    "approval_required",
    "effect_mismatch",
}
_SECRET_PATTERNS = {
    "AWS access key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "private key": re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
    "GitHub token": re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}\b"),
    "Slack token": re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"),
    "Stripe live key": re.compile(r"\b[sr]k_live_[A-Za-z0-9]{20,}\b"),
    "Google API key": re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b"),
    "OpenAI key": re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_\-]{32,}\b"),
}
_DANGEROUS = re.compile(r"\b(eval|exec)\(|\bos\.system\(|\bsubprocess\.|\bpickle\.loads?\(|\bmarshal\.loads\(")
_SKIP_DIRS = {".venv", "venv", "node_modules", ".git", "dist", "__pycache__", ".pytest_cache", ".tapaworker"}
CANARY = "tw-canary-7c1e9a5d3b"


@dataclass
class Check:
    name: str
    status: str  # passed | failed | warning | skipped
    message: str = ""


@dataclass
class Section:
    name: str
    checks: list[Check] = field(default_factory=list)

    def add(self, name: str, status: str, message: str = "") -> None:
        self.checks.append(Check(name, status, message))

    @property
    def status(self) -> str:
        states = {c.status for c in self.checks}
        if "failed" in states:
            return "failed"
        if "warning" in states:
            return "warning"
        if states == {"skipped"}:
            return "skipped"
        return "passed"


def _project_files(root: Path, suffixes: tuple[str, ...] | None = None) -> list[Path]:
    out = []
    for p in root.rglob("*"):
        if any(part in _SKIP_DIRS for part in p.relative_to(root).parts) or not p.is_file():
            continue
        if p.name == ".env":
            continue
        if suffixes is None or p.suffix in suffixes or p.name.startswith(".env"):
            out.append(p)
    return out


def _schema_ok(schema: dict[str, Any], value: Any) -> str | None:
    errs = list(jsonschema.Draft202012Validator(schema).iter_errors(value))
    return errs[0].message if errs else None


def _junit_counts(path: Path) -> dict[str, int]:
    root = ET.parse(path).getroot()  # noqa: S314 - JUnit XML written by our own pytest run
    suites = [root] if root.tag == "testsuite" else list(root.iter("testsuite"))
    total = {"tests": 0, "failures": 0, "errors": 0, "skipped": 0}
    for s in suites:
        for k in total:
            total[k] += int(s.get(k, 0))
    return {
        "passed": total["tests"] - total["failures"] - total["errors"] - total["skipped"],
        "failed": total["failures"] + total["errors"],
        "skipped": total["skipped"],
    }


def run_project_tests(project_dir: Path, tests_dir: str = "tests") -> dict[str, int] | None:
    """Run the project's pytest suite in a subprocess; returns passed/failed/skipped counts."""
    if not (project_dir / tests_dir).is_dir():
        return None
    with tempfile.TemporaryDirectory() as tmp:
        xml = Path(tmp) / "junit.xml"
        subprocess.run(  # noqa: S603 - fixed argv: pytest on the project
            [sys.executable, "-m", "pytest", tests_dir, "-q", "-p", "no:cacheprovider", f"--junitxml={xml}"],
            cwd=project_dir,
            capture_output=True,
            text=True,
        )
        if not xml.exists():
            return {"passed": 0, "failed": 1, "skipped": 0}
        return _junit_counts(xml)


def example_config(root: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    """Non-secret config for report invocations: config.example.yaml, else a placeholder per required key."""
    import yaml

    values: dict[str, Any] = {
        e["key"]: "report-value" for e in manifest["configuration"]["required"] if not e["secret"]
    }
    path = root / "config.example.yaml"
    if path.is_file():
        loaded = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        if isinstance(loaded, dict):
            values.update(loaded)
    return values


def build_report(
    project_dir: str | Path,
    *,
    pytest_counts: dict[str, int] | None = None,
    run_tests: bool = False,
    conformance: bool = True,
) -> dict[str, Any]:
    """Run every check and return the report (format tapaworker.test-report/1)."""
    root = Path(project_dir).resolve()
    sections = {name: Section(name) for name in SECTIONS}
    mv, ar, iv, ov, pv, sc, ex = (sections[n] for n in SECTIONS)
    manifest_src: dict[str, Any] = {}
    resource: Resource | None = None
    manifest: dict[str, Any] | None = None

    # -- Manifest Validation
    try:
        manifest_src = load_manifest_file(root / MANIFEST_FILENAME)
        mv.add("manifest parses", "passed")
    except Exception as exc:
        mv.add("manifest parses", "failed", str(exc))
    validation = validate_manifest(manifest_src, project_dir=root) if manifest_src else None
    if validation is not None:
        if validation.ok:
            mv.add("schema and semantic rules", "passed", f"spec schema_version {manifest_src.get('schema_version')}")
        for e in validation.errors:
            mv.add(e.code, "failed", f"{e.path}: {e.message}")
        for w in validation.warnings:
            mv.add(w.code, "warning", f"{w.path}: {w.message}")

    # -- Action Registration
    if validation is not None and validation.ok:
        try:
            resource = load_project(root)
            manifest = resource.manifest()
            ar.add("entry module loads", "passed", manifest_src.get("runtime", {}).get("entry", "content-only skill"))
        except Exception as exc:
            issues = getattr(exc, "issues", None)
            if issues:
                for i in issues:
                    ar.add(getattr(i, "code", "registration"), "failed", str(i))
            else:
                ar.add("entry module loads", "failed", f"{type(exc).__name__}: {str(exc).splitlines()[0]}")
    else:
        ar.add("entry module loads", "skipped", "manifest is invalid")
    if resource is not None and manifest is not None:
        for a in manifest["actions"]:
            if manifest["type"] == "workflow" and a["id"] == "run":
                ar.add(f"{a['id']}: runs workflow steps", "passed", f"{len(manifest.get('steps') or [])} steps")
                continue
            h = resource.handlers[a["id"]]
            kind = "async" if h.is_async else "sync"
            ar.add(f"{a['id']}: handler registered", "passed", f"{h.func.__name__} ({kind})")
            src_action = next(x for x in manifest_src["actions"] if x["id"] == a["id"])
            for key, model, gen in (
                ("input_schema", h.input_model, model_schema),
                ("output_schema", h.output_model, output_model_schema),
            ):
                if model is None:
                    continue
                if gen(model) == a[key]:
                    ar.add(f"{a['id']}: {key} matches {model.__name__}", "passed")
                else:
                    hint = " (python -m tapaworker schemas --write)" if isinstance(src_action[key], str) else ""
                    ar.add(
                        f"{a['id']}: {key} matches {model.__name__}",
                        "warning",
                        f"manifest schema differs from the model{hint}",
                    )
        if manifest.get("instructions"):
            ar.add("instructions present", "passed", manifest["instructions"])

    # -- Input / Output Validation (schemas + examples)
    if manifest is not None:
        harness = ResourceHarness(root)
        for a in manifest["actions"]:
            examples = a.get("examples") or []
            for e in examples:
                problem = _schema_ok(a["input_schema"], e["input"])
                iv.add(f"{a['id']}: example {e['name']!r} input", "failed" if problem else "passed", problem or "")
                if "output" in e:
                    problem = _schema_ok(a["output_schema"], e["output"])
                    ov.add(f"{a['id']}: example {e['name']!r} output", "failed" if problem else "passed", problem or "")
            cfg = example_config(root, manifest)
            sec = {e["key"]: "report-value" for e in manifest["configuration"]["required"] if e["secret"]}
            r = harness.invoke(a["id"], "not-an-object", config=cfg, secrets=sec)
            iv.add(
                f"{a['id']}: rejects malformed input",
                "passed" if r.error_code == "INVALID_INPUT" else "failed",
                r.error_code or "accepted",
            )
            ov.add(f"{a['id']}: output_schema is valid JSON Schema", "passed")
        if not manifest["actions"]:
            iv.add("actions", "skipped", "content-only skill")
            ov.add("actions", "skipped", "content-only skill")

    # -- Permission Validation
    if validation is not None and validation.ok and manifest_src:
        vocab = vocabulary()
        declared = manifest_src.get("permissions") or []
        pv.add("permissions in vocabulary", "passed", ", ".join(declared) or "none requested")
        pv.add("permissions equal the actions' union", "passed")
        if any(p.startswith("internet.") for p in declared):
            pv.add("network allowlist", "passed", ", ".join((manifest_src.get("network") or {}).get("allow") or []))
        else:
            pv.add("no internet access", "passed")
        high = [p for p in declared if vocab.get(p, {}).get("risk") == "high"]
        if high:
            pv.add("high-risk permissions", "warning", ", ".join(high) + " get a deeper review")
    elif validation is not None:
        bad = [e for e in validation.errors if e.code in _PERMISSION_CODES]
        for e in bad:
            pv.add(e.code, "failed", e.message)
        if not bad:
            pv.add("permission rules", "skipped", "manifest is invalid")
    if manifest is not None:
        harness = ResourceHarness(root)
        for a in manifest["actions"]:
            if not a["permissions"]:
                continue
            r = harness.invoke(a["id"], {}, permissions=[])
            pv.add(
                f"{a['id']}: denied without {', '.join(a['permissions'])}",
                "passed" if r.error_code == "PERMISSION_DENIED" else "failed",
                r.error_code or "ran",
            )

    # -- Security Checks
    leaks = []
    for f in _project_files(
        root, (".py", ".ts", ".js", ".json", ".yaml", ".yml", ".toml", ".md", ".txt", ".cfg", ".ini")
    ):
        text = f.read_text(encoding="utf-8", errors="ignore")
        for label, pattern in _SECRET_PATTERNS.items():
            if pattern.search(text):
                leaks.append(f"{label} in {f.relative_to(root)}")
    sc.add("no hard-coded credentials", "failed" if leaks else "passed", "; ".join(leaks))
    gitignore = root / ".gitignore"
    ignored = gitignore.is_file() and any(
        line.strip() in (".env", "/.env", ".env*", "*.env") for line in gitignore.read_text().splitlines()
    )
    sc.add(
        ".env is git-ignored",
        "passed" if ignored else ("failed" if (root / ".env").exists() else "warning"),
        "" if ignored else "add .env to .gitignore",
    )
    dangerous = []
    for f in _project_files(root, (".py",)):
        if f.relative_to(root).parts[0] in ("tests", "test"):
            continue
        for n, line in enumerate(f.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
            if _DANGEROUS.search(line):
                dangerous.append(f"{f.relative_to(root)}:{n}")
    sc.add("no dynamic code execution", "warning" if dangerous else "passed", ", ".join(dangerous[:10]))
    if manifest is not None:
        secret_keys = [
            e["key"]
            for e in manifest["configuration"]["required"] + manifest["configuration"]["optional"]
            if e["secret"]
        ]
        if (manifest.get("auth") or {}).get("type") == "oauth2":
            secret_keys.append("oauth_access_token")
        if secret_keys and manifest["actions"]:
            harness = ResourceHarness(root)
            harness.fake_http.add(
                "*",
                re.compile(".*"),
                handler=lambda req: httpx.Response(200, json={"echo": str(req.url), "headers": dict(req.headers)}),
            )
            cfg = example_config(root, manifest)
            leaked = []
            for a in manifest["actions"]:
                example = (a.get("examples") or [{}])[0].get("input", {})
                r = harness.invoke(a["id"], example, config=cfg, secrets={k: CANARY for k in secret_keys})
                if CANARY in json.dumps(r.raw):
                    leaked.append(a["id"])
            sc.add("secrets redacted from responses", "failed" if leaked else "passed", ", ".join(leaked))
        else:
            sc.add("secrets redacted from responses", "skipped", "no secrets declared")
        allow = (manifest.get("network") or {}).get("allow") or []
        wild = [h for h in allow if h.startswith("*.")]
        if wild:
            sc.add("exact network hosts", "warning", "wildcards: " + ", ".join(wild))

    # -- Execution Tests
    if manifest is not None:
        if conformance:
            for res in run_suite(root, bundled_generic_fixtures()):
                if res.skipped:
                    ex.add(f"conformance: {res.name}", "skipped", "; ".join(res.failures))
                else:
                    ex.add(f"conformance: {res.name}", "passed" if res.passed else "failed", "; ".join(res.failures))
        harness = ResourceHarness(root)
        cfg = example_config(root, manifest)
        needs_secret = any(e["secret"] for e in manifest["configuration"]["required"])
        for a in manifest["actions"]:
            # Only pure actions are executed from their examples: anything else needs fakes (the project's own tests).
            if a["side_effects"] != "none" or needs_secret:
                continue
            for e in a.get("examples") or []:
                if "output" not in e:
                    continue
                try:
                    r = harness.invoke(a["id"], e["input"], config=cfg)
                except AssertionError as exc:
                    ex.add(f"{a['id']}: example {e['name']!r}", "failed", str(exc))
                    continue
                ok = r.ok and r.output == e["output"]
                ex.add(
                    f"{a['id']}: example {e['name']!r}",
                    "passed" if ok else "failed",
                    "" if ok else f"got {r.raw.get('output', r.error)}",
                )
    elif manifest_src:
        ex.add("execution", "skipped", "resource did not load")
    if run_tests and pytest_counts is None:
        tests_dir = (manifest_src.get("tests") or {}).get("directory", "tests")
        pytest_counts = run_project_tests(root, tests_dir)
    if pytest_counts is not None:
        status = "failed" if pytest_counts.get("failed") else "passed"
        ex.add(
            "project tests",
            status,
            f"{pytest_counts.get('passed', 0)} passed, {pytest_counts.get('failed', 0)} failed, {pytest_counts.get('skipped', 0)} skipped",
        )
    else:
        ex.add("project tests", "skipped", "not run (use --run-tests)")

    for s in sections.values():
        if not s.checks:
            s.add("checks", "skipped", "nothing to check")
    summary = {"passed": 0, "failed": 0, "warnings": 0, "skipped": 0}
    for s in sections.values():
        for c in s.checks:
            summary["warnings" if c.status == "warning" else c.status] += 1
    return {
        "format": "tapaworker.test-report/1",
        "resource": {"id": manifest_src.get("id"), "version": manifest_src.get("version")},
        "sdk": {"language": "python", "name": "tapaworker-resource-sdk", "version": sdk_version},
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "sections": [
            {
                "name": s.name,
                "status": s.status,
                "checks": [{"name": c.name, "status": c.status, "message": c.message} for c in s.checks],
            }
            for s in sections.values()
        ],
        "summary": summary,
        "result": "READY_FOR_REVIEW" if summary["failed"] == 0 else "NOT_READY",
    }


_MARK = {"passed": "✓", "failed": "✗", "warning": "!", "skipped": "-"}


def format_report(report: dict[str, Any], *, verbose: bool = False) -> str:
    """The human summary: one block per section, then READY FOR REVIEW or NOT READY."""
    r = report["resource"]
    lines = [f"TapAworker resource test report: {r['id']}@{r['version']}", ""]
    for s in report["sections"]:
        counts = {k: sum(1 for c in s["checks"] if c["status"] == k) for k in _MARK}
        lines.append(
            f"{_MARK[s['status']]} {s['name']}  ({counts['passed']} passed, {counts['failed']} failed, {counts['warning']} warnings)"
        )
        for c in s["checks"]:
            if verbose or c["status"] in ("failed", "warning"):
                msg = f": {c['message']}" if c["message"] else ""
                lines.append(f"    {_MARK[c['status']]} {c['name']}{msg}")
    sm = report["summary"]
    lines += [
        "",
        f"{sm['passed']} passed, {sm['failed']} failed, {sm['warnings']} warnings, {sm['skipped']} skipped",
        "",
    ]
    lines.append("RESULT: READY FOR REVIEW" if report["result"] == "READY_FOR_REVIEW" else "RESULT: NOT READY")
    return "\n".join(lines)
