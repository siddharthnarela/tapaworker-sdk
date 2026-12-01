from __future__ import annotations

import json
import textwrap
import time
import uuid
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO = Path(__file__).resolve().parents[3]
SPEC = REPO / "spec"


def base_manifest(**overrides: Any) -> dict[str, Any]:
    m: dict[str, Any] = {
        "schema_version": "1.0",
        "id": "test-resource",
        "name": "Test resource",
        "description": "A resource used by the SDK's own tests.",
        "version": "1.0.0",
        "type": "tool",
        "author": {"name": "Tests"},
        "license": "MIT",
        "runtime": {"language": "python", "version": "3.12", "entry": "src/resource.py"},
        "permissions": [],
        "actions": [action("echo")],
    }
    m.update(overrides)
    return m


def action(aid: str, **overrides: Any) -> dict[str, Any]:
    a: dict[str, Any] = {
        "id": aid,
        "name": aid,
        "description": f"Test action {aid} for the SDK tests.",
        "input_schema": {"type": "object", "properties": {"text": {"type": "string"}}, "additionalProperties": False},
        "output_schema": {"type": "object"},
        "permissions": [],
        "side_effects": "none",
        "idempotent": True,
        "risk": "low",
        "requires_approval": False,
    }
    a.update(overrides)
    return a


def write_project(root: Path, manifest: dict[str, Any], code: str) -> Path:
    (root / "src").mkdir(parents=True, exist_ok=True)
    (root / "tapaworker.resource.yaml").write_text(yaml.safe_dump(manifest, sort_keys=False))
    (root / "src" / "resource.py").write_text(textwrap.dedent(code))
    return root


def request(
    action_id: str,
    input: Any = None,
    *,
    permissions: list[str] | None = None,
    config: dict[str, Any] | None = None,
    secrets: dict[str, str] | None = None,
    resource_id: str = "test-resource",
    deadline_in_ms: int = 30_000,
    env: str = "local",
) -> dict[str, Any]:
    return {
        "protocol": "tapaworker.invoke/1",
        "invocation_id": f"inv_{uuid.uuid4().hex[:8]}",
        "resource": {"id": resource_id, "version": "1.0.0"},
        "action": action_id,
        "input": {} if input is None else input,
        "context": {
            "workspace_id": "ws",
            "worker_id": "wkr",
            "permissions": permissions or [],
            "locale": "en-IN",
            "timezone": "Asia/Kolkata",
            "deadline_ms": int(time.time() * 1000) + deadline_in_ms,
            "trace_id": "tr",
            "env": env,
        },
        "config": config or {},
        "secrets": secrets or {},
    }


@pytest.fixture
def project(tmp_path: Path):
    """project(manifest, code) -> loaded tapaworker.Resource"""
    from tapaworker import load_project

    def make(manifest: dict[str, Any], code: str) -> Any:
        write_project(tmp_path, manifest, code)
        return load_project(tmp_path)

    return make


def dumps(x: Any) -> str:
    return json.dumps(x)
