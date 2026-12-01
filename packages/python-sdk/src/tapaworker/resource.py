"""Resource: the object a resource's entry module exports, with its actions registered by decorator.

Two ways to define one:

* Manifest-first (recommended; what templates use): `resource = Resource()` in src/resource.py. The loader binds
  tapaworker.resource.yaml to it, and checks that every manifest action has a handler and vice versa.
* Code-first: `Resource.create(id=..., ...)` plus action metadata in the decorator. The manifest is generated
  (schemas from Pydantic models); `resource.to_yaml()` writes it out.
"""

from __future__ import annotations

import inspect
import sys
import typing
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType
from typing import Any

import yaml
from pydantic import BaseModel

from ._version import SDK_NAME, __version__
from .errors import ManifestError
from .manifest import Issue, ensure_valid, load_manifest_file, resolve_manifest

_ACTION_META_KEYS = (
    "name",
    "description",
    "input_schema",
    "output_schema",
    "permissions",
    "side_effects",
    "idempotent",
    "risk",
    "requires_approval",
    "timeout_seconds",
    "examples",
)


def _is_model(tp: Any) -> bool:
    return inspect.isclass(tp) and issubclass(tp, BaseModel)


def model_schema(model: type[BaseModel]) -> dict[str, Any]:
    """JSON Schema 2020-12 for a Pydantic model, as the SDK writes it into manifests."""
    schema = model.model_json_schema(mode="validation")
    schema.setdefault("$schema", "https://json-schema.org/draft/2020-12/schema")
    return schema


def output_model_schema(model: type[BaseModel]) -> dict[str, Any]:
    schema = model.model_json_schema(mode="serialization")
    schema.setdefault("$schema", "https://json-schema.org/draft/2020-12/schema")
    return schema


@dataclass
class ActionHandler:
    id: str
    func: Callable[..., Any]
    is_async: bool
    input_param: str | None
    context_param: str | None
    input_model: type[BaseModel] | None = None
    output_model: type[BaseModel] | None = None
    meta: dict[str, Any] = field(default_factory=dict)


def _inspect_handler(func: Callable[..., Any]) -> tuple[str | None, str | None, Any, Any]:
    from .context import ActionContext

    sig = inspect.signature(func)
    try:
        hints = typing.get_type_hints(func)
    except Exception:  # some forward reference cannot be resolved: resolve what we can, one by one
        hints = {}
        for name, value in getattr(func, "__annotations__", {}).items():
            if isinstance(value, str):
                try:
                    value = eval(value, getattr(func, "__globals__", {}))  # noqa: S307 - annotation strings only
                except Exception:  # noqa: S112 - an unresolvable hint simply means "no model"
                    continue
            hints[name] = value
    input_param = context_param = None
    for name, p in sig.parameters.items():
        if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
            continue
        ann = hints.get(name, p.annotation)
        if ann is ActionContext or name in ("ctx", "context"):
            context_param = context_param or name
        elif input_param is None:
            input_param = name
    in_ann = hints.get(input_param) if input_param else None
    return input_param, context_param, in_ann, hints.get("return")


class Resource:
    def __init__(self, manifest: dict[str, Any] | None = None, *, project_dir: str | Path | None = None) -> None:
        self._handlers: dict[str, ActionHandler] = {}
        self._source: dict[str, Any] | None = None
        self._resolved: dict[str, Any] | None = None
        self._project_dir: Path | None = Path(project_dir) if project_dir is not None else None
        self._code_defined: dict[str, Any] | None = None
        #: The imported entry module (set by tapaworker.load_project), for tests of module-level helpers.
        self.entry_module: ModuleType | None = None
        if manifest is not None:
            self._source = manifest

    # ------------------------------------------------------------------ constructors

    @classmethod
    def create(
        cls,
        *,
        id: str,
        name: str,
        description: str,
        version: str,
        type: str = "tool",
        author: dict[str, str] | str = "Unknown",
        license: str = "proprietary",
        network_allow: list[str] | None = None,
        configuration: dict[str, Any] | None = None,
        auth: dict[str, Any] | None = None,
        execution: dict[str, Any] | None = None,
        dependencies: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
        python_version: str | None = None,
        entry: str = "src/resource.py",
        **type_fields: Any,
    ) -> Resource:
        """Define a resource in code. Extra keyword arguments (instructions, steps, accepts, produces, x-*) are copied."""
        base: dict[str, Any] = {
            "schema_version": "1.0",
            "id": id,
            "name": name,
            "description": description,
            "version": version,
            "type": type,
            "author": {"name": author} if isinstance(author, str) else author,
            "license": license,
            "runtime": {
                "language": "python",
                "version": python_version or f"{sys.version_info.major}.{sys.version_info.minor}",
                "entry": entry,
            },
        }
        for key, value in (
            ("network", {"allow": network_allow} if network_allow else None),
            ("configuration", configuration),
            ("auth", auth),
            ("dependencies", dependencies),
            ("execution", execution),
            ("metadata", metadata),
        ):
            if value:
                base[key] = value
        base.update(type_fields)
        r = cls()
        r._code_defined = base
        return r

    @classmethod
    def from_manifest(cls, path: str | Path) -> Resource:
        """A Resource bound to a manifest file. Register handlers with @resource.action afterwards."""
        p = Path(path)
        if p.is_dir():
            p = p / "tapaworker.resource.yaml"
        return cls(load_manifest_file(p), project_dir=p.parent)

    # ------------------------------------------------------------------ registration

    def action(
        self,
        id: str,
        *,
        input_model: type[BaseModel] | None = None,
        output_model: type[BaseModel] | None = None,
        **meta: Any,
    ) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        """Register the handler for action `id`. Handlers may be sync or async and take (input, ctx).

        Pydantic models are taken from the type hints (or input_model/output_model). Action metadata
        (description, permissions, side_effects, ...) is only accepted for code-first resources.
        """
        unknown = set(meta) - set(_ACTION_META_KEYS)
        if unknown:
            raise TypeError(f"unknown action option(s): {', '.join(sorted(unknown))}")

        def deco(func: Callable[..., Any]) -> Callable[..., Any]:
            if id in self._handlers:
                raise ManifestError(f"action {id!r} is registered twice")
            if meta and self._code_defined is None:
                raise ManifestError(
                    f"action {id!r}: metadata ({', '.join(sorted(meta))}) belongs in tapaworker.resource.yaml; "
                    "pass it in the decorator only for Resource.create(...) resources"
                )
            input_param, context_param, in_ann, out_ann = _inspect_handler(func)
            im = input_model or (in_ann if _is_model(in_ann) else None)
            om = output_model or (out_ann if _is_model(out_ann) else None)
            self._handlers[id] = ActionHandler(
                id=id,
                func=func,
                is_async=inspect.iscoroutinefunction(func),
                input_param=input_param,
                context_param=context_param,
                input_model=im,
                output_model=om,
                meta=dict(meta),
            )
            self._resolved = None
            return func

        return deco

    @property
    def handlers(self) -> dict[str, ActionHandler]:
        return dict(self._handlers)

    # ------------------------------------------------------------------ manifest

    def bind(self, manifest: dict[str, Any], project_dir: str | Path | None = None) -> None:
        """Attach a manifest (used by the loader). Replaces any previous one."""
        if self._code_defined is not None:
            raise ManifestError("this resource was defined with Resource.create(); it has no manifest file to bind")
        self._source = manifest
        self._project_dir = Path(project_dir) if project_dir is not None else self._project_dir
        self._resolved = None

    @property
    def is_bound(self) -> bool:
        return self._source is not None or self._code_defined is not None

    def source_manifest(self) -> dict[str, Any]:
        """The manifest as written (code-first: generated)."""
        if self._code_defined is not None:
            return self._build_code_manifest()
        if self._source is None:
            raise ManifestError(
                "resource has no manifest: load it with tapaworker.load_project() or Resource.from_manifest()"
            )
        return self._source

    def _build_code_manifest(self) -> dict[str, Any]:
        if self._code_defined is None:
            raise ManifestError("not a code-defined resource")
        m = dict(self._code_defined)
        actions = []
        for h in self._handlers.values():
            a: dict[str, Any] = {"id": h.id}
            a["name"] = h.meta.get("name") or h.id.replace("_", " ").capitalize()
            a["description"] = h.meta.get("description") or (inspect.getdoc(h.func) or "").strip() or a["name"]
            if "input_schema" in h.meta:
                a["input_schema"] = h.meta["input_schema"]
            elif h.input_model is not None:
                a["input_schema"] = model_schema(h.input_model)
            else:
                a["input_schema"] = {"type": "object"}
            if "output_schema" in h.meta:
                a["output_schema"] = h.meta["output_schema"]
            elif h.output_model is not None:
                a["output_schema"] = output_model_schema(h.output_model)
            else:
                a["output_schema"] = {"type": "object"}
            a["permissions"] = list(h.meta.get("permissions") or [])
            a["side_effects"] = h.meta.get("side_effects", "none")
            a["idempotent"] = h.meta.get("idempotent", True)
            a["risk"] = h.meta.get("risk", "low")
            a["requires_approval"] = h.meta.get("requires_approval", False)
            for opt in ("timeout_seconds", "examples"):
                if opt in h.meta:
                    a[opt] = h.meta[opt]
            actions.append(a)
        if actions or "instructions" not in m:
            m["actions"] = actions
        else:
            m.pop("runtime", None)
        m["permissions"] = sorted({p for a in actions for p in a["permissions"]})
        return m

    def registration_issues(self, manifest: dict[str, Any]) -> list[Issue]:
        """Mismatches between manifest actions and registered handlers."""
        issues: list[Issue] = []
        declared = [a["id"] for a in manifest.get("actions") or []]
        workflow = manifest.get("type") == "workflow"
        for i, aid in enumerate(declared):
            if workflow and aid == "run":
                if aid in self._handlers:
                    issues.append(
                        Issue(
                            "handler_not_allowed",
                            f"/actions/{i}",
                            "a workflow's run action is executed from steps; do not register a handler for it",
                        )
                    )
                continue
            if aid not in self._handlers:
                issues.append(Issue("handler_missing", f"/actions/{i}", f"action {aid!r} has no registered handler"))
        for hid in self._handlers:
            if hid not in declared:
                issues.append(
                    Issue("handler_undeclared", "/actions", f"handler {hid!r} is not declared in the manifest")
                )
        return issues

    def manifest(self) -> dict[str, Any]:
        """The resolved manifest (validated, defaults applied, schemas inlined, handlers checked)."""
        if self._resolved is None:
            source = self.source_manifest()
            project_dir = self._project_dir if self._code_defined is None else None
            ensure_valid(source, project_dir=project_dir)
            issues = self.registration_issues(source)
            if issues:
                raise ManifestError(f"actions of {source['id']!r} do not match their handlers", issues)
            self._resolved = resolve_manifest(source, project_dir=project_dir)
        return self._resolved

    def to_yaml(self) -> str:
        """The source manifest as YAML (code-first resources: write this to tapaworker.resource.yaml)."""
        return yaml.safe_dump(self.source_manifest(), sort_keys=False, allow_unicode=True)

    def describe(self) -> dict[str, Any]:
        """The tapaworker.describe/1 response."""
        return {
            "protocol": "tapaworker.describe/1",
            "status": "ok",
            "manifest": self.manifest(),
            "sdk": {"language": "python", "name": SDK_NAME, "version": __version__},
        }

    # ------------------------------------------------------------------ invocation

    async def handle(self, request: Any, *, services: Any = None) -> dict[str, Any]:
        """Process one tapaworker.invoke/1 or tapaworker.describe/1 message (dict, str or bytes)."""
        from .invoke import handle_message

        return await handle_message(self, request, services=services)

    def handle_sync(self, request: Any, *, services: Any = None) -> dict[str, Any]:
        import asyncio

        return asyncio.run(self.handle(request, services=services))

    def __repr__(self) -> str:
        rid = (self._code_defined or self._source or {}).get("id", "<unbound>")
        return f"Resource({rid!r}, actions={sorted(self._handlers)})"
