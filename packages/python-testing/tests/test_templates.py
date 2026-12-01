# ruff: noqa: S603  (tests run fixed commands: the runner, pytest, the CLI)
"""Every Python template, rendered like the CLI renders it, must pass its own tests, the conformance suite and
the review report (READY FOR REVIEW)."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from tapaworker.manifest import load_manifest_file, validate_manifest
from tapaworker_testing import build_report, format_report, render_template, run_suite

REPO = Path(__file__).resolve().parents[3]
TEMPLATES = REPO / "templates/python"
INDEX = json.loads((TEMPLATES / "templates.json").read_text())
NAMES = [t["name"] for t in INDEX["templates"]]
REQUIRED_FILES = [
    "tapaworker.resource.yaml",
    "src/resource.py",
    "README.md",
    ".env.example",
    "config.example.yaml",
    "requirements.txt",
    "pyproject.toml",
    ".gitignore",
    "tests/test_resource.py",
]


def test_index_lists_every_template_directory():
    dirs = sorted(p.name for p in TEMPLATES.iterdir() if p.is_dir())
    assert sorted(NAMES) == dirs
    assert len(NAMES) == 10


@pytest.fixture(scope="module", params=NAMES)
def rendered(request, tmp_path_factory):
    name = request.param
    dest = tmp_path_factory.mktemp(name) / name
    render_template(
        TEMPLATES / name,
        dest,
        {"resource_id": f"acme-{name}", "resource_name": f"Acme {name}", "author_name": "Acme Ltd"},
    )
    return name, dest


def test_template_files_and_placeholders(rendered):
    name, dest = rendered
    for f in REQUIRED_FILES:
        assert (TEMPLATES / name / f).is_file(), f
    source = (TEMPLATES / name / "tapaworker.resource.yaml").read_text()
    assert '"{{resource_id}}"' in source and '"{{author_name}}"' in source
    for p in dest.rglob("*"):
        if p.is_file():
            assert not re.search(r"\{\{(resource_id|resource_name|author_name)\}\}", p.read_text()), p
    manifest = load_manifest_file(dest)
    assert manifest["id"] == f"acme-{name}" and manifest["author"]["name"] == "Acme Ltd"
    assert next(t["type"] for t in INDEX["templates"] if t["name"] == name) == manifest["type"]
    result = validate_manifest(manifest, project_dir=dest)
    assert result.ok, [str(e) for e in result.errors]


def test_template_own_tests_pass(rendered):
    _, dest = rendered
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider"], cwd=dest, capture_output=True, text=True
    )
    assert proc.returncode == 0, proc.stdout[-3000:] + proc.stderr[-2000:]


def test_template_conformance(rendered):
    _, dest = rendered
    failed = [r for r in run_suite(dest) if not r.passed]
    assert not failed, [(r.name, r.failures) for r in failed]


def test_template_ready_for_review(rendered):
    _, dest = rendered
    report = build_report(dest, conformance=False)
    assert report["result"] == "READY_FOR_REVIEW", format_report(report)
    failed_or_warned = [c for s in report["sections"] for c in s["checks"] if c["status"] in ("failed", "warning")]
    # Only the Wikipedia template carries a (documented) wildcard-host warning.
    assert all("wildcard" in c["message"] or c["name"] == "wildcard_host" for c in failed_or_warned), failed_or_warned


def test_template_schemas_match_models(rendered):
    _, dest = rendered
    proc = subprocess.run(
        [sys.executable, "-m", "tapaworker", "schemas", "--project", str(dest)], capture_output=True, text=True
    )
    assert proc.returncode == 0, proc.stdout
