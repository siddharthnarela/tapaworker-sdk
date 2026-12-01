"""Markdown documentation generated from a resolved manifest."""

from __future__ import annotations

import json
from typing import Any

from .permissions import vocabulary


def _cell(text: Any) -> str:
    return str(text).replace("|", "\\|").replace("\n", " ")


def _type_of(schema: dict[str, Any]) -> str:
    if "enum" in schema:
        return " \\| ".join(json.dumps(v) for v in schema["enum"])
    if "const" in schema:
        return json.dumps(schema["const"])
    t = schema.get("type")
    if isinstance(t, list):
        return " \\| ".join(t)
    if t == "array":
        return f"array of {_type_of(schema.get('items') or {})}"
    if t:
        return str(t)
    for key in ("anyOf", "oneOf"):
        if key in schema:
            return " \\| ".join(_type_of(s) for s in schema[key])
    if "$ref" in schema:
        return str(schema["$ref"]).rsplit("/", 1)[-1]
    return "any"


def _fields(schema: dict[str, Any]) -> list[str]:
    props = schema.get("properties") or {}
    if not props:
        return ["_No fields._" if schema.get("type") == "object" else f"Type: `{_type_of(schema)}`"]
    required = set(schema.get("required") or [])
    lines = ["| Field | Type | Required | Description |", "|---|---|---|---|"]
    for name, sub in props.items():
        sub = sub if isinstance(sub, dict) else {}
        desc = sub.get("description") or sub.get("title") or ""
        if "default" in sub:
            desc = f"{desc} (default `{json.dumps(sub['default'])}`)".strip()
        lines.append(f"| `{name}` | {_cell(_type_of(sub))} | {'yes' if name in required else 'no'} | {_cell(desc)} |")
    return lines


def generate_docs(manifest: dict[str, Any]) -> str:
    """Markdown reference for a resolved manifest (what `python -m tapaworker docs` writes)."""
    m = manifest
    vocab = vocabulary()
    out = [f"# {m['name']}", "", m["description"], ""]
    out += [
        "| | |",
        "|---|---|",
        f"| Id | `{m['id']}` |",
        f"| Version | `{m['version']}` |",
        f"| Type | {m['type']} |",
        f"| Author | {_cell(m['author']['name'])} |",
        f"| License | {_cell(m['license'])} |",
    ]
    if m.get("runtime"):
        out.append(f"| Runtime | {m['runtime']['language']} {m['runtime']['version']} |")
    out.append("")
    out += ["## Permissions", ""]
    if m["permissions"]:
        out += ["| Permission | Risk | What it allows |", "|---|---|---|"]
        for p in m["permissions"]:
            v = vocab.get(p, {})
            out.append(f"| `{p}` | {v.get('risk', '?')} | {_cell(v.get('description', ''))} |")
    else:
        out.append("None.")
    out.append("")
    allow = (m.get("network") or {}).get("allow") or []
    out += [
        "## Network",
        "",
        ("Allowed hosts: " + ", ".join(f"`{h}`" for h in allow)) if allow else "No internet access.",
        "",
    ]
    entries = [(e, True) for e in m["configuration"]["required"]] + [(e, False) for e in m["configuration"]["optional"]]
    out += ["## Configuration", ""]
    if entries:
        out += ["| Key | Required | Secret | Description |", "|---|---|---|---|"]
        for e, req in entries:
            desc = e["description"] + (f" (default `{e['default']}`)" if "default" in e else "")
            out.append(
                f"| `{e['key']}` | {'yes' if req else 'no'} | {'yes' if e.get('secret') else 'no'} | {_cell(desc)} |"
            )
    else:
        out.append("None.")
    out.append("")
    auth = m.get("auth") or {"type": "none"}
    if auth["type"] != "none":
        out += ["## Authentication", "", f"Type: `{auth['type']}`."]
        if auth["type"] == "oauth2":
            o = auth["oauth2"]
            out.append(f"Provider `{o['provider']}`, scopes: " + ", ".join(f"`{s}`" for s in o["scopes"]) + ".")
        out.append("")
    if m.get("instructions"):
        out += ["## Instructions", "", f"See [`{m['instructions']}`]({m['instructions']}).", ""]
    if m.get("accepts"):
        out += [
            "## Processing",
            "",
            "Accepts: " + ", ".join(f"`{t}`" for t in m["accepts"]) + ". Produces: " + ", ".join(m["produces"]) + ".",
            "",
        ]
    if m.get("steps"):
        out += ["## Workflow steps", "", "| Step | Uses | When | On error |", "|---|---|---|---|"]
        for s in m["steps"]:
            out.append(f"| `{s['id']}` | `{s['uses']}` | {_cell(s.get('when') or '')} | {s.get('on_error', 'fail')} |")
        out.append("")
    if m["actions"]:
        out += ["## Actions", ""]
    for a in m["actions"]:
        out += [f"### `{a['id']}`: {a['name']}", "", a["description"], ""]
        flags = [
            f"side effects: {a['side_effects']}",
            f"risk: {a['risk']}",
            "idempotent" if a["idempotent"] else "not idempotent",
            "requires approval" if a["requires_approval"] else "no approval needed",
        ]
        if a.get("timeout_seconds"):
            flags.append(f"timeout {a['timeout_seconds']}s")
        perms = ", ".join(f"`{p}`" for p in a["permissions"]) or "none"
        out += [f"Permissions: {perms}. " + "; ".join(flags).capitalize() + ".", ""]
        out += ["**Input**", "", *_fields(a["input_schema"]), ""]
        out += ["**Output**", "", *_fields(a["output_schema"]), ""]
        for ex in a.get("examples") or []:
            out += [f"**Example: {ex['name']}**", "", "```json", json.dumps(ex["input"], indent=2), "```", ""]
            if "output" in ex:
                out += ["Returns:", "", "```json", json.dumps(ex["output"], indent=2), "```", ""]
    return "\n".join(out).rstrip() + "\n"
