"""Load, validate and resolve `tapaworker.resource.yaml` (spec 1.0).

Validation = the JSON Schema (spec/manifest.schema.json) + the semantic rules of SPEC.md §2.8.
Resolution = defaults applied and every schema inlined; it is what `describe` returns.
"""

from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import jsonschema
import yaml

from . import permissions as perms
from ._specdata import json_schema
from .errors import ManifestError

MANIFEST_FILENAME = "tapaworker.resource.yaml"
SUPPORTED_SCHEMA_VERSIONS = (
    "1.0",
    "1.1",
    "1.2",
    "1.3",
    "1.4",
    "1.5",
    "1.6",
    "1.7",
    "1.8",
    "1.9",
    "1.10",
    "1.11",
    "1.12",
)

_STEP_RESOURCE = re.compile(r"^(?P<id>[a-z][a-z0-9-]{2,62})@(?P<range>[^#\s]+)#(?P<action>[a-z][a-z0-9_]{0,63})$")
_DEPENDENCY_FILES = {"python": {"requirements.txt", "pyproject.toml"}, "typescript": {"package.json"}}

# A record already has these keys; a list's field can't use them.
_RESERVED_RECORD_KEYS = {"stage", "id", "list_id", "created_at", "updated_at"}
# Words (in a field's label or key) that a list about job applicants may not have: people are never judged by them.
_PROTECTED_WORDS = {
    *("age", "gender", "sex", "religion", "caste", "race", "ethnicity", "ethnic", "marital", "married", "pregnant"),
    *("pregnancy", "disability", "disabled", "birth", "birthday", "birthdate", "dob", "nationality", "sexuality"),
    *("sexual", "political", "tribe", "children", "community"),
}
# A list that names job applicants is a hiring list, whether or not it says so.
_HIRING_WORDS = {"candidate", "candidates", "applicant", "applicants", "recruitment", "recruiting", "hiring"}


def _at_least(m: dict[str, Any], version: str) -> bool:
    """Whether the manifest's schema_version is this spec minor or a newer one ("1.10" comes after "1.9")."""
    have = m.get("schema_version")
    order = SUPPORTED_SCHEMA_VERSIONS
    return have in order and order.index(str(have)) >= order.index(version)


@dataclass(frozen=True)
class Issue:
    """One validation problem: a stable `code` (SPEC.md §2.8), a JSON-pointer `path` and a message."""

    code: str
    path: str
    message: str
    severity: str = "error"  # error | warning

    def __str__(self) -> str:
        return f"[{self.code}] {self.path or '/'}: {self.message}"

    def to_dict(self) -> dict[str, str]:
        return {"code": self.code, "path": self.path, "message": self.message, "severity": self.severity}


@dataclass
class ValidationResult:
    errors: list[Issue] = field(default_factory=list)
    warnings: list[Issue] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors

    @property
    def codes(self) -> list[str]:
        return [i.code for i in self.errors]

    def error(self, code: str, path: str, message: str) -> None:
        self.errors.append(Issue(code, path, message))

    def warn(self, code: str, path: str, message: str) -> None:
        self.warnings.append(Issue(code, path, message, "warning"))


# --------------------------------------------------------------------------------------------- loading


def load_manifest_file(path: str | Path) -> dict[str, Any]:
    """Parse a manifest file (YAML or JSON). Raises ManifestError if it is not a mapping."""
    p = Path(path)
    if p.is_dir():
        p = p / MANIFEST_FILENAME
    try:
        data = yaml.safe_load(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ManifestError(f"manifest not found: {p}") from None
    except yaml.YAMLError as exc:
        raise ManifestError(f"{p} is not valid YAML: {exc}") from None
    if not isinstance(data, dict):
        raise ManifestError(f"{p} must contain a mapping at the top level")
    return data


def find_manifest(start: str | Path) -> Path:
    """Find tapaworker.resource.yaml in `start` or its parents."""
    p = Path(start).resolve()
    if p.is_file():
        p = p.parent
    for d in (p, *p.parents):
        candidate = d / MANIFEST_FILENAME
        if candidate.is_file():
            return candidate
    raise ManifestError(f"no {MANIFEST_FILENAME} found in {p} or its parents")


# --------------------------------------------------------------------------------------------- validation


def _pointer(parts: Any) -> str:
    return "".join(f"/{str(x).replace('~', '~0').replace('/', '~1')}" for x in parts)


def _schema_errors(data: dict[str, Any]) -> list[Issue]:
    validator = jsonschema.Draft202012Validator(json_schema("manifest.schema.json"))
    issues = []
    for err in sorted(validator.iter_errors(data), key=lambda e: (list(e.absolute_path), e.message)):
        issues.append(Issue("schema_violation", _pointer(err.absolute_path), err.message))
    return issues


def _is_valid_json_schema(schema: Any) -> str | None:
    try:
        jsonschema.Draft202012Validator.check_schema(schema)
    except jsonschema.SchemaError as exc:
        return str(exc.message)
    return None


def validate_manifest(data: Any, *, project_dir: str | Path | None = None) -> ValidationResult:
    """Validate a parsed manifest. With `project_dir` (project mode) referenced files are checked too."""
    result = ValidationResult()
    if not isinstance(data, dict):
        result.error("schema_violation", "", "the manifest must be a mapping")
        return result
    sv = data.get("schema_version")
    if not isinstance(sv, str) or sv not in SUPPORTED_SCHEMA_VERSIONS:
        result.error(
            "unsupported_schema_version",
            "/schema_version",
            f"schema_version must be one of {', '.join(repr(v) for v in SUPPORTED_SCHEMA_VERSIONS)} (a string), got {sv!r}",
        )
        return result
    result.errors.extend(_schema_errors(data))
    if result.errors:
        return result
    _semantic(data, result)
    if project_dir is not None:
        _files(data, Path(project_dir), result)
    return result


def _semantic(m: dict[str, Any], r: ValidationResult) -> None:
    actions: list[dict[str, Any]] = m.get("actions") or []
    vocab = perms.vocabulary()
    ids = [a["id"] for a in actions]

    seen: set[str] = set()
    for i, aid in enumerate(ids):
        if aid in seen:
            r.error("duplicate_action_id", f"/actions/{i}/id", f"action id {aid!r} is used more than once")
        seen.add(aid)

    config = m.get("configuration") or {}
    keys_seen: set[str] = set()
    for section in ("required", "optional"):
        for i, entry in enumerate(config.get(section) or []):
            if entry["key"] in keys_seen:
                r.error(
                    "duplicate_config_key",
                    f"/configuration/{section}/{i}/key",
                    f"configuration key {entry['key']!r} is declared twice",
                )
            keys_seen.add(entry["key"])

    for i, p in enumerate(m.get("permissions") or []):
        if p not in vocab:
            r.error("unknown_permission", f"/permissions/{i}", f"{p!r} is not in the permission vocabulary")
    union: set[str] = set()
    for ai, a in enumerate(actions):
        for pi, p in enumerate(a.get("permissions") or []):
            union.add(p)
            if p not in vocab:
                r.error(
                    "unknown_permission",
                    f"/actions/{ai}/permissions/{pi}",
                    f"{p!r} is not in the permission vocabulary",
                )
    declared = set(m.get("permissions") or [])
    if declared != union:
        missing, extra = sorted(union - declared), sorted(declared - union)
        parts = []
        if missing:
            parts.append(f"used by actions but not declared: {', '.join(missing)}")
        if extra:
            parts.append(f"declared but used by no action: {', '.join(extra)}")
        r.error(
            "permissions_mismatch",
            "/permissions",
            "top-level permissions must equal the union of the actions' permissions; " + "; ".join(parts),
        )

    every = declared | union
    if any(p.startswith("internet.") for p in every) and not (m.get("network") or {}).get("allow"):
        r.error(
            "network_allow_required", "/network/allow", "internet.* permissions require a non-empty network.allow list"
        )

    if "connects_to" in m:  # spec 1.11: the outside system it connects to (SPEC.md 2.4)
        if not _at_least(m, "1.11"):
            r.error("schema_version_too_low", "/schema_version", 'connects_to needs schema_version "1.11"')
        if not m.get("runtime"):
            r.error("connects_to_invalid", "/connects_to", "only a resource with code connects to another system")
        elif not (m.get("network") or {}).get("allow"):
            r.error(
                "connects_to_invalid", "/connects_to", "connects_to needs the system's web addresses in network.allow"
            )

    exec_timeout = (m.get("execution") or {}).get("timeout_seconds", 30)
    too_old_for_long = False
    for ai, a in enumerate(actions):
        base = f"/actions/{ai}"
        strongest = max(
            (perms.effect_of(p) for p in a.get("permissions") or [] if p in vocab),
            key=perms.EFFECT_ORDER.__getitem__,
            default="none",
        )
        if perms.EFFECT_ORDER[a["side_effects"]] < perms.EFFECT_ORDER[strongest]:
            r.error(
                "side_effects_understated",
                f"{base}/side_effects",
                f"side_effects {a['side_effects']!r} is weaker than {strongest!r}, required by the action's permissions",
            )
        if a["risk"] == "high" and not a["requires_approval"]:
            r.error(
                "approval_required",
                f"{base}/requires_approval",
                "actions with risk high must set requires_approval: true",
            )
        top_risk = max(
            (perms.risk_of(p) for p in a.get("permissions") or [] if p in vocab),
            key=perms.RISK_ORDER.__getitem__,
            default="low",
        )
        if perms.RISK_ORDER[a["risk"]] < perms.RISK_ORDER[top_risk]:
            r.warn(
                "risk_understated",
                f"{base}/risk",
                f"risk {a['risk']!r} is lower than {top_risk!r}, the risk of one of its permissions",
            )
        if "timeout_seconds" in a and a["timeout_seconds"] > exec_timeout:
            r.error(
                "action_timeout_exceeds_execution",
                f"{base}/timeout_seconds",
                f"timeout_seconds {a['timeout_seconds']} exceeds execution.timeout_seconds {exec_timeout}",
            )
        background = a.get("background") is True
        if background and not _at_least(m, "1.2"):
            r.error("schema_version_too_low", "/schema_version", 'background needs schema_version "1.2"')
        if a.get("timeout_seconds", exec_timeout) > 300 and not _at_least(m, "1.12") and not too_old_for_long:
            too_old_for_long = True  # once, however many actions
            r.error("schema_version_too_low", "/schema_version", 'timeout_seconds over 300 needs schema_version "1.12"')
        if background and m.get("type") == "workflow":
            r.error("background_not_allowed", f"{base}/background", "workflow actions cannot be background jobs")
        if not background and a.get("timeout_seconds", exec_timeout) > 30:
            r.warn(
                "long_action_not_background",
                f"{base}/timeout_seconds",
                "the platform stops other actions after 30 s; set background: true (tasks only, up to 900 s)",
            )
        for key in ("input_schema", "output_schema"):
            schema = a[key]
            if isinstance(schema, dict):
                problem = _is_valid_json_schema(schema)
                if problem:
                    r.error("invalid_json_schema", f"{base}/{key}", f"not a valid JSON Schema 2020-12: {problem}")
                elif key == "input_schema" and schema.get("type") != "object":
                    r.error("input_schema_not_object", f"{base}/input_schema", "input_schema must have type: object")
        if not a.get("examples"):
            r.warn("missing_examples", f"{base}/examples", "add at least one example; reviewers and Workers use them")

    _results(m, r)
    _evals(m, r)
    _acting(m, r)

    t = m["type"]
    if t == "workflow":
        if "run" not in ids:
            r.error("workflow_run_action_missing", "/actions", "a workflow needs an action with id 'run'")
        dep_ids = {d["id"] for d in (m.get("dependencies") or {}).get("resources") or []}
        step_ids: set[str] = set()
        for si, step in enumerate(m.get("steps") or []):
            if step["id"] in step_ids:
                r.error("duplicate_step_id", f"/steps/{si}/id", f"step id {step['id']!r} is used more than once")
            step_ids.add(step["id"])
            uses = step["uses"]
            if uses.startswith("action:"):
                target = uses.split(":", 1)[1]
                if target not in ids:
                    r.error("unknown_step_action", f"/steps/{si}/uses", f"{target!r} is not an action of this resource")
                elif target == "run":
                    r.error(
                        "unknown_step_action", f"/steps/{si}/uses", "a step cannot call the workflow's own run action"
                    )
            else:
                match = _STEP_RESOURCE.match(uses)
                if match and match["id"] not in dep_ids:
                    r.error(
                        "undeclared_dependency",
                        f"/steps/{si}/uses",
                        f"resource {match['id']!r} is not declared in dependencies.resources",
                    )
    if t == "knowledge_processor" and "process" not in ids:
        r.error(
            "knowledge_process_action_missing", "/actions", "a knowledge processor needs an action with id 'process'"
        )

    auth_type = (m.get("auth") or {}).get("type", "none")
    if auth_type in ("api_key", "basic") and not any(e.get("secret") for e in config.get("required") or []):
        r.error(
            "auth_secret_missing",
            "/configuration/required",
            f"auth type {auth_type} needs at least one required secret configuration entry",
        )
    if auth_type == "oauth2" and "oauth_access_token" in keys_seen:
        r.warn(
            "reserved_config_key", "/configuration", "oauth_access_token is injected by the platform; do not declare it"
        )

    runtime = m.get("runtime")
    dep_file = (m.get("dependencies") or {}).get("file")
    if runtime and dep_file and dep_file not in _DEPENDENCY_FILES[runtime["language"]]:
        r.error(
            "dependency_file_mismatch",
            "/dependencies/file",
            f"{dep_file} does not suit a {runtime['language']} resource",
        )

    for di, dep in enumerate((m.get("dependencies") or {}).get("resources") or []):
        rng = dep["version"].strip()
        if rng in ("*", "x", "X") or (rng.startswith(">") and "<" not in rng):
            r.warn(
                "unbounded_dependency",
                f"/dependencies/resources/{di}/version",
                "the range has no upper bound; a new major version can break this resource",
            )
    for hi, host in enumerate((m.get("network") or {}).get("allow") or []):
        if host.startswith("*."):
            r.warn(
                "wildcard_host", f"/network/allow/{hi}", f"{host} allows every subdomain; list exact hosts when you can"
            )


def _evals(m: dict[str, Any], r: ValidationResult) -> None:
    """Spec 1.4 quality tests: schema_version, and a content-only skill, a policy (spec 1.5) or a role (spec 1.6)
    needs at least 3 to be published (warning)."""
    evals = m.get("evals") or []
    if evals and not _at_least(m, "1.4"):
        r.error("schema_version_too_low", "/schema_version", 'evals needs schema_version "1.4"')
    if m.get("type") == "policy" and not _at_least(m, "1.5"):
        r.error("schema_version_too_low", "/schema_version", 'a policy needs schema_version "1.5"')
    if m.get("type") == "role" and not _at_least(m, "1.6"):
        r.error("schema_version_too_low", "/schema_version", 'a role needs schema_version "1.6"')
    role_voice = isinstance(m.get("role"), dict) and "voice" in m["role"]
    if (m.get("type") == "voice" or role_voice) and not _at_least(m, "1.7"):
        r.error(
            "schema_version_too_low",
            "/schema_version",
            'a voice needs schema_version "1.7"'
            if m.get("type") == "voice"
            else 'role.voice needs schema_version "1.7"',
        )
    if m.get("type") == "role" and isinstance(m.get("role"), dict):
        _lists(m, m["role"], "/role/lists", r)
        _outcomes(m, m["role"], "/role/outcomes", r)
    if m.get("type") == "worker":
        raw = m.get("worker")
        w: dict[str, Any] = raw if isinstance(raw, dict) else {}
        if isinstance(w.get("role"), dict):
            _lists(m, w["role"], "/worker/role/lists", r)
            _outcomes(m, w["role"], "/worker/role/outcomes", r)
        if not _at_least(m, "1.8"):
            r.error("schema_version_too_low", "/schema_version", 'a packaged Worker needs schema_version "1.8"')
        parts = [*(w.get("skills") or []), *(w.get("policies") or []), *([w["voice"]] if w.get("voice") else [])]
        ids = [str(p.get("id")) for p in parts if isinstance(p, dict)]
        dup = sorted({x for x in ids if ids.count(x) > 1})
        if dup:
            r.error("duplicate_part_id", "/worker", f"bundled part ids must be unique: {', '.join(dup)}")
        if w.get("voice") and isinstance(w.get("role"), dict) and "voice" in w["role"]:
            r.error(
                "worker_voice_conflict",
                "/worker/role/voice",
                "a Worker with a bundled voice uses it: remove role.voice",
            )
    if m.get("type") in ("skill", "policy", "role", "worker") and not m.get("actions") and len(evals) < 3:
        r.warn(
            "evals_missing",
            "/evals",
            f"a content-only {m['type']} needs at least 3 evals to be published (it has {len(evals)})",
        )


def _words(*texts: Any) -> set[str]:
    return set(re.findall(r"[a-z]+", " ".join(str(t) for t in texts).lower()))


def _lists(m: dict[str, Any], role: dict[str, Any], base: str, r: ValidationResult) -> None:
    """Spec 1.10: the lists of records a role keeps (SPEC.md 2.3h)."""
    if "lists" in role and not _at_least(m, "1.10"):
        r.error("schema_version_too_low", "/schema_version", 'lists needs schema_version "1.10"')
    if "helpers" in role and not _at_least(m, "1.12"):  # spec 1.12: temporary helpers (SPEC.md 2.3i)
        r.error("schema_version_too_low", "/schema_version", 'helpers needs schema_version "1.12"')
    if "channels" in role and not _at_least(m, "1.12"):  # spec 1.12: where it can write to people (SPEC.md 2.3k)
        r.error("schema_version_too_low", "/schema_version", 'channels needs schema_version "1.12"')
    lists = [x for x in role.get("lists") or [] if isinstance(x, dict)]
    for key in ("id", "name"):
        seen: set[str] = set()
        for i, x in enumerate(lists):
            v = str(x.get(key)).strip().lower()
            if v in seen:
                r.error("duplicate_list_id", f"{base}/{i}/{key}", f"two lists have the same {key} {x.get(key)!r}")
            seen.add(v)
    for i, x in enumerate(lists):
        _list(x, f"{base}/{i}", r)


def _outcomes(m: dict[str, Any], role: dict[str, Any], base: str, r: ValidationResult) -> None:
    """Spec 1.12: the results a Worker is hired for (SPEC.md 2.3j)."""
    if "outcomes" in role and not _at_least(m, "1.12"):
        r.error("schema_version_too_low", "/schema_version", 'outcomes needs schema_version "1.12"')
    lists = {str(x.get("id")): x for x in role.get("lists") or [] if isinstance(x, dict)}
    names: set[str] = set()
    counted: set[tuple[Any, ...]] = set()
    for i, o in enumerate(x for x in role.get("outcomes") or [] if isinstance(x, dict)):

        def bad(key: str, message: str, i: int = i, o: dict[str, Any] = o) -> None:
            r.error("outcome_invalid", f"{base}/{i}/{key}", f"outcome {o.get('name')!r}: {message}")

        name = str(o.get("name")).strip().lower()
        what = (o.get("counts"), o.get("list"), o.get("stage"))
        if name in names:
            bad("name", "two outcomes have the same name")
        if what in counted:
            bad("counts", "another outcome already counts exactly this")
        names.add(name)
        counted.add(what)
        if o.get("counts") != "stage" and ("list" in o or "stage" in o):
            bad("list" if "list" in o else "stage", "only counts: stage has a list or a stage")
        elif "stage" in o and "list" not in o:
            bad("stage", "say which list this stage is in")
        elif "list" in o and str(o["list"]) not in lists:
            bad("list", f"the role has no list {o['list']!r}")
        elif "stage" in o:
            stages = lists[str(o["list"])].get("stages") or []
            if not any(isinstance(s, dict) and s.get("key") == o["stage"] for s in stages):
                bad("stage", f"list {o['list']!r} has no stage {o['stage']!r}")


def _list(x: dict[str, Any], at: str, r: ValidationResult) -> None:
    lid = x.get("id")

    def bad(path: str, message: str) -> None:
        r.error("list_invalid", f"{at}/{path}", f"list {lid!r}: {message}")

    for what in ("fields", "stages"):
        keys: set[str] = set()
        labels: set[str] = set()
        for j, row in enumerate(x.get(what) or []):
            label = str(row.get("label")).strip().lower()
            if str(row.get("key")) in keys or label in labels:
                bad(f"{what}/{j}", f"two {what} have the same key or label ({row.get('label')!r})")
            keys.add(str(row.get("key")))
            labels.add(label)
    fields = [f for f in x.get("fields") or [] if isinstance(f, dict)]
    if fields and fields[0].get("type", "text") != "text":
        bad("fields/0/type", "the first field is the record's name, so it must be type text")
    for j, f in enumerate(fields):
        kind, key = f.get("type", "text"), f.get("key")
        if key in _RESERVED_RECORD_KEYS:
            bad(f"fields/{j}/key", f"{key!r} can't be used as a field key")
        options = [str(o).strip().lower() for o in f.get("options") or []]
        if kind == "choice" and (not options or "" in options or len(set(options)) != len(options)):
            bad(f"fields/{j}/options", f"choice field {key!r} needs different options")
        if kind != "choice" and "options" in f:
            bad(f"fields/{j}/options", f"only a choice field has options ({key!r})")
        if kind != "money" and "currency" in f:
            bad(f"fields/{j}/currency", f"only a money field has a currency ({key!r})")
    if x.get("hiring") is True or _words(lid, x.get("name"), x.get("item")) & _HIRING_WORDS:
        for j, f in enumerate(fields):
            if _words(f.get("label"), f.get("key")) & _PROTECTED_WORDS:
                r.error(
                    "list_protected_field",
                    f"{at}/fields/{j}",
                    f"list {lid!r} is about job applicants, so it can't have the field {f.get('label')!r}",
                )


def _results(m: dict[str, Any], r: ValidationResult) -> None:
    """Spec 1.3 result types: schema_version, unique ids, an object schema, examples that match it (warning)."""
    results = [x for x in m.get("results") or [] if isinstance(x, dict)]
    if results and not _at_least(m, "1.3"):
        r.error("schema_version_too_low", "/schema_version", 'results needs schema_version "1.3"')
    seen: set[str] = set()
    for i, res in enumerate(results):
        rid = str(res.get("id"))
        if rid in seen:
            r.error("duplicate_result_id", f"/results/{i}/id", f"result id {rid!r} is used more than once")
        seen.add(rid)
        schema = res.get("schema")
        if not isinstance(schema, dict):
            continue
        problem = _is_valid_json_schema(schema)
        if problem:
            r.error("invalid_json_schema", f"/results/{i}/schema", f"not a valid JSON Schema 2020-12: {problem}")
            continue
        if schema.get("type") != "object":
            r.error("result_schema_not_object", f"/results/{i}/schema/type", "a result's schema must have type: object")
            continue
        v = jsonschema.Draft202012Validator(schema)
        for j, ex in enumerate(res.get("examples") or []):
            err = next(iter(v.iter_errors(ex)), None)
            if err is not None:
                r.warn(
                    "example_invalid", f"/results/{i}/examples/{j}", f"example does not match the schema: {err.message}"
                )


def _files(m: dict[str, Any], root: Path, r: ValidationResult) -> None:
    def check(rel: str, path: str, what: str) -> Path | None:
        f = root / rel
        if not f.is_file():
            r.error("file_not_found", path, f"{what} {rel!r} does not exist")
            return None
        return f

    if m.get("runtime"):
        check(m["runtime"]["entry"], "/runtime/entry", "entry")
    if m.get("instructions"):
        check(m["instructions"], "/instructions", "instructions file")
    for i, sk in enumerate((m.get("worker") or {}).get("skills") or []):  # a packaged Worker's bundled skills
        check(f"docs/{sk['instructions']}", f"/worker/skills/{i}/instructions", "the bundled skill's instructions file")
    dep_file = (m.get("dependencies") or {}).get("file")
    if dep_file:
        check(dep_file, "/dependencies/file", "dependency file")
    readme = (m.get("docs") or {}).get("readme", "README.md")
    if not (root / readme).is_file():
        r.warn("readme_missing", "/docs/readme", f"{readme} does not exist")
    tests_dir = (m.get("tests") or {}).get("directory", "tests")
    has_code = bool(m.get("runtime") or m.get("actions"))  # content has no code to test: its evals are its tests
    if has_code and not (root / tests_dir).is_dir():
        r.warn("tests_missing", "/tests/directory", f"tests directory {tests_dir!r} does not exist")
    for ai, a in enumerate(m.get("actions") or []):
        for key in ("input_schema", "output_schema"):
            if not isinstance(a[key], str):
                continue
            path = f"/actions/{ai}/{key}"
            f = check(a[key], path, "schema")
            if f is None:
                continue
            try:
                schema = json.loads(f.read_text(encoding="utf-8"))
            except ValueError as exc:
                r.error("invalid_json_schema", path, f"{a[key]} is not valid JSON: {exc}")
                continue
            problem = _is_valid_json_schema(schema)
            if problem:
                r.error("invalid_json_schema", path, f"{a[key]} is not a valid JSON Schema 2020-12: {problem}")
            elif key == "input_schema" and (not isinstance(schema, dict) or schema.get("type") != "object"):
                r.error("input_schema_not_object", path, f"{a[key]} must have type: object")


def ensure_valid(data: dict[str, Any], *, project_dir: str | Path | None = None) -> ValidationResult:
    """Validate and raise ManifestError listing every error."""
    result = validate_manifest(data, project_dir=project_dir)
    if not result.ok:
        raise ManifestError(f"invalid manifest for {data.get('id', '<unknown>')!r}", result.errors)
    return result


# --------------------------------------------------------------------------------------------- resolution


def resolve_manifest(data: dict[str, Any], *, project_dir: str | Path | None = None) -> dict[str, Any]:
    """Defaults applied, path-based schemas inlined. The input must already be valid."""
    m = copy.deepcopy(data)
    root = Path(project_dir) if project_dir is not None else None
    m.setdefault("network", {}).setdefault("allow", [])
    cfg = m.setdefault("configuration", {})
    for section in ("required", "optional"):
        entries = cfg.setdefault(section, [])
        for e in entries:
            e.setdefault("secret", False)
    m.setdefault("auth", {"type": "none"})
    ex = m.setdefault("execution", {})
    ex.setdefault("timeout_seconds", 30)
    ex.setdefault("memory_mb", 256)
    rt = ex.setdefault("retries", {})
    rt.setdefault("max", 0)
    rt.setdefault("backoff", "exponential")
    m.setdefault("tests", {}).setdefault("directory", "tests")
    m.setdefault("docs", {}).setdefault("readme", "README.md")
    m.setdefault("actions", [])
    if m.get("runtime"):
        m["runtime"].setdefault("export", "resource" if m["runtime"]["language"] == "python" else "default")
    for step in m.get("steps") or []:
        step.setdefault("with", {})
        step.setdefault("on_error", "fail")
    for a in m["actions"]:
        for key in ("input_schema", "output_schema"):
            if isinstance(a[key], str):
                if root is None:
                    raise ManifestError(f"cannot inline {a[key]!r} without a project directory")
                a[key] = json.loads((root / a[key]).read_text(encoding="utf-8"))
    return m


def load_project_manifest(project_dir: str | Path) -> tuple[dict[str, Any], dict[str, Any], ValidationResult]:
    """Read, validate (project mode) and resolve a project's manifest: (source, resolved, validation)."""
    root = Path(project_dir)
    source = load_manifest_file(root / MANIFEST_FILENAME)
    result = ensure_valid(source, project_dir=root)
    return source, resolve_manifest(source, project_dir=root), result


def configuration_entries(manifest: dict[str, Any]) -> list[tuple[dict[str, Any], bool]]:
    """Every configuration entry with whether it is required."""
    cfg = manifest.get("configuration") or {}
    return [(e, True) for e in cfg.get("required") or []] + [(e, False) for e in cfg.get("optional") or []]


def _acting(m: dict[str, Any], r: ValidationResult) -> None:
    """Spec 1.9: what an action does outside (effect) and the 2 evals an action that acts outside needs: one where the
    Worker should use it (expect.calls) and one where it should not (expect.does_not_call). Error from 1.9, warning
    before (the registry needs them before publishing)."""
    is19 = _at_least(m, "1.9")
    actions = [a for a in m.get("actions") or [] if isinstance(a, dict)]
    evals = [e for e in m.get("evals") or [] if isinstance(e, dict)]
    ids = {str(a.get("id")) for a in actions}
    too_low = False
    for i, ev in enumerate(evals):
        raw = ev.get("expect")
        x: dict[str, Any] = raw if isinstance(raw, dict) else {}
        named = ([x["calls"]] if isinstance(x.get("calls"), str) else []) + [
            str(v) for v in x.get("does_not_call") or [] if isinstance(v, str)
        ]
        if ("calls" in x or "does_not_call" in x) and not is19:
            too_low = True
        for aid in dict.fromkeys(named):
            if aid not in ids:
                r.error(
                    "unknown_action",
                    f"/evals/{i}/expect",
                    f"eval {ev.get('name')!r} names action {aid!r}, which this resource does not have",
                )
    if too_low:
        r.error(
            "schema_version_too_low",
            "/schema_version",
            'evals that check tool calls (calls, does_not_call) need schema_version "1.9"',
        )
    for i, a in enumerate(actions):
        eff, side, aid = a.get("effect"), a.get("side_effects"), str(a.get("id"))
        if eff is not None and not is19:
            r.error(
                "schema_version_too_low",
                "/schema_version",
                f'action {aid!r} sets effect, which needs schema_version "1.9"',
            )
        if eff in ("sends", "books", "spends") and side != "external":
            r.error(
                "effect_mismatch",
                f"/actions/{i}/side_effects",
                f"action {aid!r} has effect {eff!r}, which acts outside the company, so it needs side_effects: external",
            )
        if eff in ("writes", "deletes") and side not in ("write", "external"):
            r.error(
                "effect_mismatch",
                f"/actions/{i}/side_effects",
                f"action {aid!r} has effect {eff!r}, so it needs side_effects: write or external",
            )
        if eff == "spends" and a.get("requires_approval") is not True:
            r.error(
                "approval_required",
                f"/actions/{i}/requires_approval",
                f"action {aid!r} spends money, so it must set requires_approval: true",
            )
        if side != "external":
            continue
        if eff is None and is19:
            r.warn(
                "effect_missing",
                f"/actions/{i}",
                f"action {aid!r} acts outside the company but does not say how; it counts as effect: sends",
            )
        asks = any((e.get("expect") or {}).get("calls") == aid for e in evals)
        not_ = any(aid in ((e.get("expect") or {}).get("does_not_call") or []) for e in evals)
        if not (asks and not_):
            missing = " and ".join(
                x
                for x in (
                    "" if asks else f"one where the Worker should use it (expect.calls: {aid})",
                    "" if not_ else f"one where it should not (expect.does_not_call: [{aid}])",
                )
                if x
            )
            msg = f"action {aid!r} acts outside the company, so it needs 2 evals; add {missing}"
            (r.error if is19 else r.warn)("acting_tests_missing", "/evals", msg)
