# ruff: noqa: S603  (tests run fixed commands: the runner, pytest, the CLI)
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

import yaml
from tapaworker_testing import build_report, format_report

REPO = Path(__file__).resolve().parents[3]
PY = REPO / "spec/conformance/resources/python"


def section(report, name):
    return next(s for s in report["sections"] if s["name"] == name)


def test_report_ready_for_conformance_resource():
    report = build_report(PY)
    assert report["format"] == "tapaworker.test-report/1"
    assert [s["name"] for s in report["sections"]] == [
        "Manifest Validation",
        "Action Registration",
        "Input Validation",
        "Output Validation",
        "Permission Validation",
        "Security Checks",
        "Execution Tests",
    ]
    assert report["result"] == "READY_FOR_REVIEW", format_report(report)
    assert format_report(report).endswith("RESULT: READY FOR REVIEW")


def test_report_not_ready_for_a_bad_project(tmp_path):
    shutil.copytree(PY, tmp_path / "p")
    p = tmp_path / "p"
    m = yaml.safe_load((p / "tapaworker.resource.yaml").read_text())
    m["permissions"] = []  # mismatch with the fetch action
    (p / "tapaworker.resource.yaml").write_text(yaml.safe_dump(m, sort_keys=False))
    (p / "src" / "keys.py").write_text(
        'AWS_KEY = "' + "AKIA" + "ABCDEFGH" + "IJKLMNOP" + '"\n'
    )  # assembled so no key-shaped literal is committed
    (p / ".env").write_text("api_token=x\n")
    report = build_report(p)
    assert report["result"] == "NOT_READY"
    failed = {c["name"] for s in report["sections"] for c in s["checks"] if c["status"] == "failed"}
    assert {"permissions_mismatch", "no hard-coded credentials", ".env is git-ignored"} <= failed
    assert format_report(report).endswith("RESULT: NOT READY")


def test_report_flags_secret_leaks_and_registration(tmp_path):
    shutil.copytree(PY, tmp_path / "p")
    p = tmp_path / "p"
    code = (p / "src/resource.py").read_text().replace('@resource.action("crash")', '@resource.action("crash_renamed")')
    (p / "src/resource.py").write_text(code)
    report = build_report(p)
    assert section(report, "Action Registration")["status"] == "failed"


def test_cli_report_and_pytest_plugin(tmp_path):
    shutil.copytree(PY, tmp_path / "p")
    p = tmp_path / "p"
    (p / "tests").mkdir()
    (p / "tests/test_it.py").write_text(
        textwrap.dedent("""
        import pytest

        @pytest.fixture
        def tapaworker_config():
            return {"greeting": "Hello"}

        def test_echo(invoke):
            assert invoke("echo", {"message": "a"}).assert_ok()["greeting"] == "Hello"

        def test_conformance(tapaworker_conformance):
            tapaworker_conformance.assert_passes()

        @pytest.mark.tapaworker_live
        def test_live(invoke):
            raise AssertionError("must be skipped")
    """)
    )
    (p / ".gitignore").write_text(".env\n")
    out = tmp_path / "report.json"
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", f"--tapaworker-report={out}"],
        cwd=p,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "RESULT: READY FOR REVIEW" in proc.stdout
    report = json.loads(out.read_text())
    tests = next(c for c in section(report, "Execution Tests")["checks"] if c["name"] == "project tests")
    assert tests["message"].startswith("2 passed, 0 failed, 1 skipped")
    cli = subprocess.run(
        [
            sys.executable,
            "-m",
            "tapaworker_testing",
            "report",
            "--project",
            str(p),
            "--run-tests",
            "--json",
            str(tmp_path / "r2.json"),
        ],
        capture_output=True,
        text=True,
    )
    assert cli.returncode == 0, cli.stdout
    conf = subprocess.run(
        [sys.executable, "-m", "tapaworker_testing", "conformance", "--project", str(p)], capture_output=True, text=True
    )
    assert conf.returncode == 0 and "pass  describe" in conf.stdout
