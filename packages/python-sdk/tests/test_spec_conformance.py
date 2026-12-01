# ruff: noqa: S603  (tests run fixed commands: the runner, pytest, the CLI)
"""The SDK against the canonical spec: manifest fixtures, invoke fixtures, and the bundled spec copies."""

from __future__ import annotations

import re
import subprocess
import sys

import pytest
import yaml
from conftest import REPO, SPEC
from tapaworker.manifest import load_manifest_file, validate_manifest

VALID = sorted((SPEC / "conformance/manifests/valid").glob("*.yaml"))
INVALID = sorted((SPEC / "conformance/manifests/invalid").glob("*.yaml"))
PY_RESOURCE = SPEC / "conformance/resources/python"


@pytest.mark.parametrize("path", VALID, ids=lambda p: p.name)
def test_valid_manifests(path):
    result = validate_manifest(load_manifest_file(path))
    assert result.ok, [str(e) for e in result.errors]


@pytest.mark.parametrize("path", INVALID, ids=lambda p: p.name)
def test_invalid_manifests(path):
    expected = re.search(r"^#\s*expected_error:\s*(\S+)", path.read_text(), re.M).group(1)
    result = validate_manifest(load_manifest_file(path))
    assert expected in result.codes, [str(e) for e in result.errors]


def test_every_semantic_code_has_an_invalid_fixture():
    text = (SPEC / "SPEC.md").read_text()
    section = text[text.index("### 2.8") : text.index("## 3.")]
    spec_codes = set(re.findall(r"^\| `([a-z_]+)` \|", section, re.M))
    fixture_codes = {re.search(r"expected_error:\s*(\S+)", p.read_text()).group(1) for p in INVALID}
    # file_not_found needs a project directory; it is covered in test_manifest.py.
    assert spec_codes - fixture_codes == {"file_not_found"}


def test_bundled_spec_is_in_sync():
    proc = subprocess.run(
        [sys.executable, str(REPO / "packages/python-sdk/scripts/sync_spec.py"), "--check"],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stdout


def test_python_conformance_resource_matches_neutral_manifest():
    neutral = yaml.safe_load((SPEC / "conformance/resources/conformance-resource.yaml").read_text())
    python = yaml.safe_load((PY_RESOURCE / "tapaworker.resource.yaml").read_text())
    python.pop("runtime")
    assert python == neutral


def _fixtures(kind):
    from tapaworker_testing.conformance import load_fixtures

    return load_fixtures(SPEC / "conformance/invoke" / kind)


@pytest.mark.parametrize("fixture", _fixtures("conformance"), ids=lambda f: f["name"])
def test_invoke_conformance_fixtures(fixture):
    from tapaworker_testing.conformance import run_fixture

    result = run_fixture(fixture, PY_RESOURCE, load_manifest_file(PY_RESOURCE / "tapaworker.resource.yaml"))
    assert result.passed, (result.failures, result.stderr)


@pytest.mark.parametrize("fixture", _fixtures("generic"), ids=lambda f: f["name"])
def test_invoke_generic_fixtures(fixture):
    from tapaworker_testing.conformance import run_fixture

    result = run_fixture(fixture, PY_RESOURCE, load_manifest_file(PY_RESOURCE / "tapaworker.resource.yaml"))
    assert result.passed, (result.failures, result.stderr)
