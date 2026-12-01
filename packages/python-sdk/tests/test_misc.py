# ruff: noqa: S603  (tests run fixed commands: the runner, pytest, the CLI)
"""Retry helpers, docs generation, local config and the CLI."""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys

import pytest
from conftest import REPO, base_manifest, write_project
from tapaworker import errors as E
from tapaworker import generate_docs, load_local_config, load_project, retry, retry_async
from tapaworker.retry import backoff_delays

PY = REPO / "spec/conformance/resources/python"


def test_retry_only_retryable_errors():
    attempts = []

    @retry(3, backoff="none")
    def flaky():
        attempts.append(1)
        if len(attempts) < 3:
            raise E.RateLimitedError("slow")
        return "ok"

    assert flaky() == "ok" and len(attempts) == 3

    @retry(3, backoff="none")
    def fatal():
        attempts.append(1)
        raise E.UnauthorizedError("no")

    attempts.clear()
    with pytest.raises(E.UnauthorizedError):
        fatal()
    assert len(attempts) == 1


def test_retry_async_and_delays():
    n = []

    async def fn():
        n.append(1)
        if len(n) == 1:
            raise E.UpstreamError("x")
        return 5

    assert asyncio.run(retry_async(fn, backoff="none")) == 5
    assert list(backoff_delays(3, backoff="fixed", base=0.2)) == [0.2, 0.2]
    assert all(0 <= d <= 8 for d in backoff_delays(6))


def test_generate_docs():
    text = generate_docs(load_project(PY).manifest())
    assert text.startswith("# Conformance resource")
    assert "### `echo`: Echo" in text
    assert "| `internet.read` | medium |" in text
    assert "allowed.example.com" in text


def test_local_config(tmp_path, monkeypatch):
    m = base_manifest(
        configuration={
            "required": [{"key": "token", "description": "t", "secret": True}],
            "optional": [{"key": "region", "description": "r"}, {"key": "level", "description": "l"}],
        }
    )
    write_project(tmp_path, m, "")
    (tmp_path / ".env").write_text('# comment\ntoken="abc123"\nregion=ignored-for-non-secrets\n')
    (tmp_path / "config.yaml").write_text("region: ap-south-1\n")
    monkeypatch.setenv("level", "debug")
    config, secrets = load_local_config(tmp_path)
    assert config == {"region": "ap-south-1", "level": "debug"}
    assert secrets == {"token": "abc123"}


def cli(*args, stdin=None):
    return subprocess.run([sys.executable, "-m", *args], capture_output=True, text=True, input=stdin)


def test_cli_validate_describe_docs_invoke(tmp_path):
    assert cli("tapaworker", "validate", "--project", str(PY)).returncode == 0
    out = json.loads(cli("tapaworker", "validate", "--project", str(PY), "--json").stdout)
    assert out["ok"] is True and out["warnings"]
    d = json.loads(cli("tapaworker", "describe", "--project", str(PY)).stdout)
    assert d["manifest"]["actions"][0]["id"] == "echo"
    docs = tmp_path / "ACTIONS.md"
    assert cli("tapaworker", "docs", "--project", str(PY), "--out", str(docs)).returncode == 0
    assert docs.read_text().startswith("# Conformance resource")
    (tmp_path / "proj").mkdir()
    proc = cli("tapaworker", "invoke", "echo", "--input", '{"message": "hey"}', "--project", str(PY))
    assert json.loads(proc.stdout)["error"]["code"] == "CONFIG_MISSING"  # greeting not in config.yaml


def test_cli_validate_reports_registration_problems(tmp_path):
    write_project(tmp_path, base_manifest(), "from tapaworker import Resource\nresource = Resource()\n")
    proc = cli("tapaworker", "validate", "--project", str(tmp_path))
    assert proc.returncode == 1 and "handler_missing" in proc.stdout


def test_runner_survives_broken_entry(tmp_path):
    write_project(tmp_path, base_manifest(), "raise RuntimeError('import boom')\n")
    proc = cli("tapaworker.runner", "--project", str(tmp_path), stdin='{"protocol": "tapaworker.describe/1"}')
    assert proc.returncode == 0
    assert json.loads(proc.stdout)["error"]["code"] == "LOAD_FAILED"


def test_runner_keeps_stdout_clean_when_code_prints(tmp_path):
    code = "print('noise at import')\nfrom tapaworker import Resource\nresource = Resource()\n\n@resource.action('echo')\ndef echo(input):\n    print('noise in handler')\n    return {}\n"
    write_project(tmp_path, base_manifest(), code)
    req = {
        "protocol": "tapaworker.invoke/1",
        "invocation_id": "i",
        "resource": {"id": "test-resource", "version": "1.0.0"},
        "action": "echo",
        "input": {},
        "context": {
            "workspace_id": "w",
            "worker_id": "k",
            "permissions": [],
            "locale": "en",
            "timezone": "UTC",
            "deadline_ms": 9999999999999,
            "trace_id": "t",
            "env": "local",
        },
    }
    proc = cli("tapaworker.runner", "--project", str(tmp_path), stdin=json.dumps(req))
    assert len(proc.stdout.strip().splitlines()) == 1
    assert json.loads(proc.stdout)["status"] == "ok"
    assert "noise in handler" in proc.stderr
