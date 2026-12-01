"""The permission vocabulary (spec/permissions.yaml) and helpers."""

from __future__ import annotations

from collections.abc import Iterable

from ._specdata import permissions_vocabulary

EFFECT_ORDER = {"none": 0, "read": 1, "write": 2, "external": 3}
RISK_ORDER = {"low": 0, "medium": 1, "high": 2}


def vocabulary() -> dict[str, dict[str, object]]:
    """Every known permission with its description, risk, effect and implied permissions."""
    return permissions_vocabulary()


def is_known(permission: str) -> bool:
    return permission in permissions_vocabulary()


def expand(permissions: Iterable[str]) -> frozenset[str]:
    """Add implied permissions (e.g. crm.write implies crm.read), transitively. Unknown names are kept."""
    vocab = permissions_vocabulary()
    out: set[str] = set()
    todo = list(permissions)
    while todo:
        p = todo.pop()
        if p in out:
            continue
        out.add(p)
        todo.extend(str(x) for x in vocab.get(p, {}).get("implies") or [])
    return frozenset(out)


def effect_of(permission: str) -> str:
    return str(permissions_vocabulary().get(permission, {}).get("effect", "none"))


def risk_of(permission: str) -> str:
    return str(permissions_vocabulary().get(permission, {}).get("risk", "low"))
