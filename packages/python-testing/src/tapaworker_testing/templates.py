"""Render a template directory (the CLI does the same): replace {{resource_id}}, {{resource_name}}, {{author_name}}."""

from __future__ import annotations

import shutil
from pathlib import Path

PLACEHOLDERS = ("resource_id", "resource_name", "author_name")
_SKIP_DIRS = {".venv", "__pycache__", ".pytest_cache", "node_modules", "dist", ".tapaworker"}


def render_template(src: str | Path, dest: str | Path, values: dict[str, str]) -> Path:
    """Copy `src` to `dest`, replacing exactly the tokens {{resource_id}}, {{resource_name}}, {{author_name}}.

    Other `{{ ... }}` text (e.g. workflow templates like {{ input.name }}) is left untouched.
    """
    missing = [k for k in PLACEHOLDERS if k not in values]
    if missing:
        raise ValueError(f"missing placeholder values: {', '.join(missing)}")
    src, dest = Path(src), Path(dest)
    for path in sorted(src.rglob("*")):
        rel = path.relative_to(src)
        if any(part in _SKIP_DIRS for part in rel.parts):
            continue
        target = dest / rel
        if path.is_dir():
            target.mkdir(parents=True, exist_ok=True)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            shutil.copyfile(path, target)
            continue
        for key in PLACEHOLDERS:
            text = text.replace("{{" + key + "}}", values[key])
        target.write_text(text, encoding="utf-8")
    return dest
