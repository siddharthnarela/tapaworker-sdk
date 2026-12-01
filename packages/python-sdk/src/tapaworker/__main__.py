"""Developer commands for Python resources (the `tapaworker` CLI calls these for Python projects).

python -m tapaworker validate [--project DIR] [--json]
python -m tapaworker describe [--project DIR]
python -m tapaworker docs     [--project DIR] [--out FILE]
python -m tapaworker schemas  [--project DIR] [--write]
python -m tapaworker invoke ACTION [--input JSON] [--project DIR] [--grant PERM ...] [--env local]
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from .errors import ManifestError
from .manifest import MANIFEST_FILENAME, load_manifest_file, validate_manifest


def _validate(args: argparse.Namespace) -> int:
    root = Path(args.project)
    try:
        data = load_manifest_file(root / MANIFEST_FILENAME)
    except ManifestError as exc:
        print(exc, file=sys.stderr)
        return 1
    result = validate_manifest(data, project_dir=root)
    registration: list[Any] = []
    if result.ok and data.get("runtime"):
        from .loader import load_project

        try:
            load_project(root)
        except ManifestError as exc:
            registration = exc.issues or [str(exc)]
        except Exception as exc:
            registration = [f"entry failed to import: {type(exc).__name__}: {exc}"]
    if args.json:
        print(
            json.dumps(
                {
                    "ok": result.ok and not registration,
                    "errors": [e.to_dict() for e in result.errors]
                    + [
                        i.to_dict() if hasattr(i, "to_dict") else {"code": "load_failed", "path": "", "message": str(i)}
                        for i in registration
                    ],
                    "warnings": [w.to_dict() for w in result.warnings],
                },
                indent=2,
            )
        )
    else:
        for e in result.errors:
            print(f"error   {e}")
        for i in registration:
            print(f"error   {i}")
        for w in result.warnings:
            print(f"warning {w}")
        print("valid" if result.ok and not registration else "invalid")
    return 0 if result.ok and not registration else 1


def _describe(args: argparse.Namespace) -> int:
    from .runner import run

    resp = run(args.project, json.dumps({"protocol": "tapaworker.describe/1"}))
    print(json.dumps(resp, indent=2, ensure_ascii=False))
    return 0 if resp["status"] == "ok" else 1


def _docs(args: argparse.Namespace) -> int:
    from .docs import generate_docs
    from .loader import load_project

    text = generate_docs(load_project(args.project).manifest())
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"wrote {args.out}")
    else:
        sys.stdout.write(text)
    return 0


def _schemas(args: argparse.Namespace) -> int:
    """Compare (or --write) path-based manifest schemas with the ones generated from Pydantic models."""
    from .loader import load_project
    from .resource import model_schema, output_model_schema

    root = Path(args.project)
    resource = load_project(root, validate=False)
    source = resource.source_manifest()
    stale = 0
    for a in source.get("actions") or []:
        h = resource.handlers.get(a["id"])
        if h is None:
            continue
        for key, model, gen in (
            ("input_schema", h.input_model, model_schema),
            ("output_schema", h.output_model, output_model_schema),
        ):
            if model is None:
                continue
            generated = gen(model)
            if not isinstance(a[key], str):
                print(f"{a['id']}.{key}: inline in the manifest; generated schema:\n{json.dumps(generated, indent=2)}")
                continue
            path = root / a[key]
            current = json.loads(path.read_text()) if path.is_file() else None
            if current == generated:
                print(f"{a['id']}.{key}: up to date ({a[key]})")
            elif args.write:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(generated, indent=2) + "\n")
                print(f"{a['id']}.{key}: wrote {a[key]}")
            else:
                stale += 1
                print(f"{a['id']}.{key}: differs from {model.__name__} (run with --write)")
    return 1 if stale else 0


def _invoke(args: argparse.Namespace) -> int:
    from .loader import load_local_config
    from .runner import run

    manifest = load_manifest_file(Path(args.project) / MANIFEST_FILENAME)
    config, secrets = load_local_config(args.project, manifest)
    action = next((a for a in manifest.get("actions") or [] if a["id"] == args.action), None)
    grants = args.grant if args.grant is not None else list((action or {}).get("permissions") or [])
    request = {
        "protocol": "tapaworker.invoke/1",
        "invocation_id": f"local-{uuid.uuid4().hex[:12]}",
        "resource": {"id": manifest.get("id"), "version": manifest.get("version")},
        "action": args.action,
        "input": json.loads(args.input),
        "context": {
            "workspace_id": "ws_local",
            "department_id": None,
            "worker_id": "wkr_local",
            "permissions": grants,
            "locale": "en-IN",
            "timezone": "Asia/Kolkata",
            "deadline_ms": int(time.time() * 1000) + 300_000,
            "trace_id": f"tr_{uuid.uuid4().hex[:12]}",
            "env": args.env,
        },
        "config": config,
        "secrets": secrets,
    }
    resp = run(args.project, json.dumps(request))
    print(json.dumps(resp, indent=2, ensure_ascii=False))
    return 0 if resp["status"] == "ok" else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tapaworker", description="TapAworker Python resource tools")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("validate", help="validate the manifest and handler registration")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=_validate)
    p = sub.add_parser("describe", help="print the resolved manifest (tapaworker.describe/1)")
    p.set_defaults(fn=_describe)
    p = sub.add_parser("docs", help="generate Markdown docs from the manifest")
    p.add_argument("--out")
    p.set_defaults(fn=_docs)
    p = sub.add_parser("schemas", help="check/write schema files generated from Pydantic models")
    p.add_argument("--write", action="store_true")
    p.set_defaults(fn=_schemas)
    p = sub.add_parser("invoke", help="invoke an action locally with config.yaml/.env")
    p.add_argument("action")
    p.add_argument("--input", default="{}")
    p.add_argument("--grant", nargs="*", help="permissions to grant (default: the action's)")
    p.add_argument("--env", default="local", choices=["local", "staging", "prod"])
    p.set_defaults(fn=_invoke)
    for sp in sub.choices.values():
        sp.add_argument("--project", default=".")
    args = parser.parse_args(argv)
    try:
        return int(args.fn(args))
    except ManifestError as exc:
        print(exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
