"""The local runner protocol (SPEC §4): one JSON request on stdin, one JSON response on stdout.

    python -m tapaworker.runner --project <dir>

Logs go to stderr. Exit code 0 whenever a response was written.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from typing import Any

from .context import stderr_sink
from .invoke import Services, handle_message


def run(project: str, raw: str) -> dict[str, Any]:
    from .loader import _stdout_to_stderr, load_project

    resource = None
    load_error: Exception | None = None
    with _stdout_to_stderr():
        try:
            resource = load_project(project)
        except Exception as exc:  # reported in the response, never as a crash
            load_error = exc
        return asyncio.run(
            handle_message(resource, raw, services=Services(log_sink=stderr_sink), load_error=load_error)
        )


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
