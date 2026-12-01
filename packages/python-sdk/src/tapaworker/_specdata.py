"""Access to the spec files bundled in the package (copies of the repository's spec/ directory)."""

from __future__ import annotations

import json
from functools import cache
from importlib import resources
from typing import Any

import yaml


def _read(name: str) -> str:
    return resources.files("tapaworker").joinpath("_spec", name).read_text(encoding="utf-8")


@cache
def spec_version() -> str:
    return _read("VERSION").strip()


@cache
def json_schema(name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(_read(name))
    return data


@cache
def permissions_vocabulary() -> dict[str, dict[str, Any]]:
    data = yaml.safe_load(_read("permissions.yaml"))
    perms: dict[str, dict[str, Any]] = data["permissions"]
    return perms


@cache
def error_codes() -> dict[str, dict[str, Any]]:
    codes: dict[str, dict[str, Any]] = yaml.safe_load(_read("error-codes.yaml"))["codes"]
    return codes
