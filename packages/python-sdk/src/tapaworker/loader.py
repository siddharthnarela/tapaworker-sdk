"""Load a resource project: manifest + entry module -> a bound, checked Resource."""

from __future__ import annotations

import contextlib
import importlib.util
import os
import re
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import yaml

from .errors import ManifestError
from .manifest import MANIFEST_FILENAME, configuration_entries, load_manifest_file
from .resource import Resource

_counter = 0


@contextlib.contextmanager
def _stdout_to_stderr() -> Iterator[None]:
    """Code that prints during import must not corrupt the runner's stdout protocol."""
    saved = sys.stdout
    sys.stdout = sys.stderr
    try:
        yield
    finally:
        sys.stdout = saved


def load_project(project_dir: str | Path = ".", *, validate: bool = True) -> Resource:
    """Validate the project's manifest, import its entry module and return the bound Resource.

    Raises ManifestError (with every issue) when the manifest is invalid or actions and handlers do not match.
    validate=False skips those checks (used to generate schema files that do not exist yet).
    """
    global _counter
    root = Path(project_dir).resolve()
    source = load_manifest_file(root / MANIFEST_FILENAME)
    runtime = source.get("runtime")
    if not runtime:  # content-only skill
        resource = Resource(source, project_dir=root)
        resource.manifest()
        return resource
    if runtime.get("language") != "python":
        raise ManifestError(
            f"{root.name} is a {runtime.get('language')} resource; the Python SDK runs python resources only"
        )
    entry = root / runtime["entry"]
    if not entry.is_file():
        resource = Resource(source, project_dir=root)
        resource.manifest()  # raises file_not_found with the full issue list
        raise ManifestError(f"entry {runtime['entry']!r} does not exist")
    # Appended (not prepended) so a project file such as src/resource.py never shadows a stdlib module.
    for p in (str(entry.parent), str(root)):
        if p not in sys.path:
            sys.path.append(p)
    _counter += 1
    safe = re.sub(r"[^A-Za-z0-9_]", "_", source.get("id", "resource"))
    module_name = f"_tapaworker_entry_{safe}_{_counter}"
    spec = importlib.util.spec_from_file_location(module_name, entry)
    if spec is None or spec.loader is None:
        raise ManifestError(f"cannot import {entry}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    with _stdout_to_stderr():
        spec.loader.exec_module(module)
    export = runtime.get("export", "resource")
    exported = getattr(module, export, None)
    if not isinstance(exported, Resource):
        raise ManifestError(f"{runtime['entry']} must export a tapaworker.Resource named {export!r}")
    exported.bind(source, root)
    exported.entry_module = module
    if validate:
        exported.manifest()  # validates manifest + handler registration
    return exported


def _parse_dotenv(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        out[key] = value
    return out


def load_local_config(
    project_dir: str | Path, manifest: dict[str, Any] | None = None
) -> tuple[dict[str, Any], dict[str, str]]:
    """Local config and secrets (SPEC §2.5): config.yaml + .env, then environment variables of the same name."""
    root = Path(project_dir)
    manifest = manifest or load_manifest_file(root / MANIFEST_FILENAME)
    file_config: dict[str, Any] = {}
    cfg_path = root / "config.yaml"
    if cfg_path.is_file():
        loaded = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
        if not isinstance(loaded, dict):
            raise ManifestError("config.yaml must contain a mapping")
        file_config = loaded
    dotenv = _parse_dotenv(root / ".env")
    config: dict[str, Any] = {}
    secrets: dict[str, str] = {}
    for entry, _required in configuration_entries(manifest):
        key = entry["key"]
        if entry.get("secret"):
            value = dotenv.get(key, os.environ.get(key))
            if value:
                secrets[key] = value
        else:
            if key in file_config:
                config[key] = file_config[key]
            elif key in os.environ:
                config[key] = os.environ[key]
    if (manifest.get("auth") or {}).get("type") == "oauth2":
        token = dotenv.get("oauth_access_token", os.environ.get("oauth_access_token"))  # noqa: SIM112 - key name fixed by the spec
        if token:
            secrets["oauth_access_token"] = token
    return config, secrets
