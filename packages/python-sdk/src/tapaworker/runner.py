"""The local runner protocol (SPEC §4): one JSON request on stdin, one JSON response on stdout.

    python -m tapaworker.runner --project <dir>

Logs go to stderr. Exit code 0 whenever a response was written. When the request's env is "local" and the project
has a tapaworker.mocks.json, the platform capabilities (ctx.knowledge, ctx.crm, ctx.email, ctx.calendar,
ctx.resources) are served by a FakePlatform built from it, and what it did is printed to stderr.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any

from .context import stderr_sink
from .invoke import Services, handle_message

MOCKS_FILENAME = "tapaworker.mocks.json"


def _is_local(raw: str) -> bool:
    try:
        req = json.loads(raw)
    except ValueError:
        return False
    return isinstance(req, dict) and isinstance(req.get("context"), dict) and req["context"].get("env") == "local"


def _mock_platform(project: str, raw: str) -> Any:
    """A FakePlatform from <project>/tapaworker.mocks.json, only for env local (None otherwise)."""
    file = Path(project) / MOCKS_FILENAME
    if not file.is_file() or not _is_local(raw):
        return None
    try:
        mocks = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        sys.stderr.write(f"tapaworker runner: ignoring {file}: {exc}\n")
        return None
    from .fake_platform import FakePlatform

    return FakePlatform.from_mocks(mocks if isinstance(mocks, dict) else {})


def run(project: str, raw: str) -> dict[str, Any]:
    from .loader import _stdout_to_stderr, load_project

    resource = None
    load_error: Exception | None = None
    fake = _mock_platform(project, raw)
    services = Services(log_sink=stderr_sink, **(fake.services() if fake is not None else {}))
    with _stdout_to_stderr():
        try:
            resource = load_project(project)
        except Exception as exc:  # reported in the response, never as a crash
            load_error = exc
        response = asyncio.run(handle_message(resource, raw, services=services, load_error=load_error))
    if fake is not None:
        for line in fake.activity():
            sys.stderr.write(f"[{MOCKS_FILENAME}] {line}\n")
    return response


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tapaworker.runner", description=__doc__.splitlines()[0])
    parser.add_argument("--project", default=".", help="resource project directory (default: .)")
    args = parser.parse_args(argv)
    raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
    response = run(args.project, raw)
    out = sys.stdout
    out.write(json.dumps(response, ensure_ascii=False) + "\n")
    out.flush()
    # A timed-out sync handler may still be running in a daemon thread; exit without waiting for it.
    sys.stderr.flush()
    os._exit(0)


if __name__ == "__main__":
    raise SystemExit(main())
