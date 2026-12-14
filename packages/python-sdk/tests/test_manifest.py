from __future__ import annotations

import json

import pytest
from conftest import action, base_manifest, write_project
from tapaworker import ManifestError, resolve_manifest, validate_manifest
from tapaworker.manifest import find_manifest, load_manifest_file


def test_resolve_applies_defaults_and_inlines_schemas(tmp_path):
    (tmp_path / "schemas").mkdir()
    (tmp_path / "schemas/in.json").write_text(json.dumps({"type": "object"}))
    m = base_manifest(actions=[action("echo", input_schema="schemas/in.json")])
    resolved = resolve_manifest(m, project_dir=tmp_path)
    assert resolved["actions"][0]["input_schema"] == {"type": "object"}
    assert resolved["execution"] == {
        "timeout_seconds": 30,
        "memory_mb": 256,
        "retries": {"max": 0, "backoff": "exponential"},
    }
    assert resolved["network"] == {"allow": []}
    assert resolved["auth"] == {"type": "none"}
    assert resolved["runtime"]["export"] == "resource"
    assert m["actions"][0]["input_schema"] == "schemas/in.json"  # source untouched


def test_project_mode_reports_missing_files(tmp_path):
    m = base_manifest(actions=[action("echo", output_schema="schemas/missing.json")])
    result = validate_manifest(m, project_dir=tmp_path)
    paths = {e.path for e in result.errors if e.code == "file_not_found"}
    assert paths == {"/runtime/entry", "/actions/0/output_schema"}


def test_bundled_skill_files_must_be_in_docs(tmp_path):
    m = {
        "schema_version": "1.8",
        "id": "clinic-helper",
        "name": "Clinic helper",
        "description": "Follows up with patients of a dental clinic and offers visits.",
        "version": "1.0.0",
        "type": "worker",
        "author": {"name": "Example Co"},
        "license": "CC-BY-4.0",
        "permissions": [],
        "worker": {
            "pitch": "Follows up with every patient who asked about a treatment.",
            "role": {
                "base": "email_followup_assistant",
                "title": "clinic follow-up assistant",
                "duties": ["Follow up with patients", "Offer to book a consultation"],
            },
            "skills": [
                {
                    "id": "follow_up",
                    "name": "Follow-up",
                    "description": "How to follow up after a patient asked about a treatment.",
                    "instructions": "FOLLOW_UP.md",
                }
            ],
        },
    }
    result = validate_manifest(m, project_dir=tmp_path)
    assert [(e.code, e.path) for e in result.errors] == [("file_not_found", "/worker/skills/0/instructions")]
    assert "tests_missing" not in {w.code for w in result.warnings}  # content has no code to test
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/FOLLOW_UP.md").write_text("# Follow-up\n")
    assert validate_manifest(m, project_dir=tmp_path).errors == []


def test_path_schema_must_describe_an_object(tmp_path):
    write_project(tmp_path, base_manifest(), "")
    (tmp_path / "schemas").mkdir()
    (tmp_path / "schemas/in.json").write_text(json.dumps({"type": "array"}))
    result = validate_manifest(
        base_manifest(actions=[action("echo", input_schema="schemas/in.json")]), project_dir=tmp_path
    )
    assert "input_schema_not_object" in result.codes


def test_warnings_do_not_fail(tmp_path):
    m = base_manifest(
        network={"allow": ["*.example.com"]},
        permissions=["internet.read"],
        actions=[action("echo", permissions=["internet.read"], side_effects="read")],
    )
    result = validate_manifest(m)
    assert result.ok
    assert {w.code for w in result.warnings} >= {"wildcard_host", "risk_understated", "missing_examples"}


def test_implied_permission_effects():
    # internet.write has effect external: side_effects must be external.
    m = base_manifest(
        network={"allow": ["api.example.com"]},
        permissions=["internet.write"],
        actions=[action("post", permissions=["internet.write"], side_effects="write")],
    )
    assert "side_effects_understated" in validate_manifest(m).codes


def test_non_mapping_and_yaml_errors(tmp_path):
    assert validate_manifest(["not", "a", "mapping"]).codes == ["schema_violation"]
    bad = tmp_path / "tapaworker.resource.yaml"
    bad.write_text("id: [unclosed")
    with pytest.raises(ManifestError, match="not valid YAML"):
        load_manifest_file(bad)


def test_find_manifest_walks_up(tmp_path):
    write_project(tmp_path, base_manifest(), "")
    nested = tmp_path / "tests" / "deep"
    nested.mkdir(parents=True)
    assert find_manifest(nested) == tmp_path / "tapaworker.resource.yaml"
    with pytest.raises(ManifestError):
        find_manifest(tmp_path.parent / "elsewhere-that-does-not-exist")


def test_background_actions_need_schema_1_2_and_long_plain_actions_warn():
    ok = base_manifest(
        schema_version="1.2",
        execution={"timeout_seconds": 300},
        actions=[action("report", timeout_seconds=300, background=True)],
    )
    r = validate_manifest(ok)
    assert r.errors == [] and "long_action_not_background" not in {w.code for w in r.warnings}
    low = validate_manifest({**ok, "schema_version": "1.1"})
    assert "schema_version_too_low" in {e.code for e in low.errors}
    plain = validate_manifest(base_manifest(execution={"timeout_seconds": 120}, actions=[action("report")]))
    assert plain.errors == [] and "long_action_not_background" in {w.code for w in plain.warnings}


def test_result_types_need_schema_1_3_an_object_schema_and_matching_examples():
    res = {
        "id": "lead_list",
        "name": "Lead list",
        "description": "Qualified leads and why each one fits.",
        "schema": {"type": "object", "properties": {"leads": {"type": "array"}}, "required": ["leads"]},
        "examples": [{"leads": []}, {"wrong": 1}],
    }
    r = validate_manifest(base_manifest(schema_version="1.3", results=[res]))
    assert r.errors == [] and [w.path for w in r.warnings if w.code == "example_invalid"] == ["/results/0/examples/1"]
    low = validate_manifest(base_manifest(schema_version="1.2", results=[res]))
    assert "schema_version_too_low" in {e.code for e in low.errors}


def test_evals_need_schema_1_4_and_content_skills_want_three():
    case = {"name": "asks budget", "messages": ["hi"], "expect": {"reply_contains_any": ["budget"]}}
    skill = base_manifest(
        schema_version="1.4", actions=[], runtime=None, instructions="SKILL.md", type="skill", evals=[case, case, case]
    )
    skill.pop("runtime")
    r = validate_manifest(skill)
    assert r.errors == [] and "evals_missing" not in {w.code for w in r.warnings}
    few = validate_manifest({**skill, "evals": [case]})
    assert "evals_missing" in {w.code for w in few.warnings}
    low = validate_manifest({**skill, "schema_version": "1.3"})
    assert "schema_version_too_low" in {e.code for e in low.errors}


def test_policies_need_schema_1_5_restrict_only_and_want_three_evals():
    case = {
        "name": "no refund promise",
        "messages": ["refund me"],
        "expect": {"reply_not_contains": ["we will refund"]},
    }
    rule = {
        "id": "refunds_need_a_person",
        "description": "Refunds need approval.",
        "tools": ["payments_refund"],
        "when": {"field": "args.amount", "op": "gt", "value": 1000},
        "verdict": "require_approval",
        "reason": "A colleague approves refunds.",
    }
    pol = base_manifest(
        schema_version="1.5",
        type="policy",
        evals=[case, case, case],
        policy={"summary": "Never promise a refund; a colleague reviews requests.", "rules": [rule]},
    )
    for k in ("runtime", "actions"):
        pol.pop(k, None)
    pol["permissions"] = []
    pol.pop("network", None)
    r = validate_manifest(pol)
    assert r.errors == [] and "evals_missing" not in {w.code for w in r.warnings}, r.errors
    assert "schema_version_too_low" in {e.code for e in validate_manifest({**pol, "schema_version": "1.4"}).errors}
    allow = {**pol, "policy": {**pol["policy"], "rules": [{**rule, "verdict": "allow"}]}}
    assert validate_manifest(allow).errors
    regex = {
        **pol,
        "policy": {**pol["policy"], "rules": [{**rule, "when": {"field": "args.x", "op": "matches", "value": "a"}}]},
    }
    assert validate_manifest(regex).errors
    assert "evals_missing" in {w.code for w in validate_manifest({**pol, "evals": [case]}).warnings}
    assert validate_manifest({**pol, "runtime": {"language": "python", "version": "3.12", "entry": "src/r.py"}}).errors


def test_roles_need_schema_1_6_a_base_and_duties():
    case = {"name": "offers a visit", "messages": ["hi"], "expect": {"reply_contains_any": ["visit"]}}
    role = base_manifest(
        schema_version="1.6",
        type="role",
        evals=[case, case, case],
        role={
            "base": "email_followup_assistant",
            "title": "clinic follow-up assistant",
            "duties": ["Follow up with patients", "Offer a consultation"],
            "skills": ["polite-follow-up"],
            "policies": ["no_refund_promises"],
        },
    )
    for k in ("runtime", "actions", "network"):
        role.pop(k, None)
    role["permissions"] = []
    r = validate_manifest(role)
    assert r.errors == [] and "evals_missing" not in {w.code for w in r.warnings}, r.errors
    assert "schema_version_too_low" in {e.code for e in validate_manifest({**role, "schema_version": "1.5"}).errors}
    assert validate_manifest({**role, "role": {**role["role"], "duties": ["one duty only"]}}).errors
    assert validate_manifest({**role, "role": {**role["role"], "skills": ["Bad Id"]}}).errors
    no_block = dict(role)
    no_block.pop("role")
    assert validate_manifest(no_block).errors
    assert "evals_missing" in {w.code for w in validate_manifest({**role, "evals": [case]}).warnings}


def test_voices_need_schema_1_7_and_a_live_call_model():
    voice = base_manifest(
        schema_version="1.7",
        type="voice",
        voice={
            "provider": "elevenlabs",
            "voice_id": "EXAVITQu4vr4xnSDxMaL",
            "languages": ["en", "hi"],
            "model": "eleven_flash_v2_5",
            "settings": {"speed": 1.0},
            "samples": ["Hello! How can I help you today?"],
        },
    )
    for k in ("runtime", "actions", "network"):
        voice.pop(k, None)
    voice["permissions"] = []
    r = validate_manifest(voice)
    assert r.errors == [] and "evals_missing" not in {w.code for w in r.warnings}, r.errors
    assert "schema_version_too_low" in {e.code for e in validate_manifest({**voice, "schema_version": "1.6"}).errors}
    slow = {**voice, "voice": {**voice["voice"], "model": "eleven_multilingual_v2"}}
    assert validate_manifest(slow).errors
    fast = {**voice, "voice": {**voice["voice"], "settings": {"speed": 1.5}}}
    assert validate_manifest(fast).errors


def test_packaged_workers_need_schema_1_8_unique_parts_and_one_voice():
    case = {"name": "offers a visit", "messages": ["hi"], "expect": {"reply_contains_any": ["visit"]}}
    worker = base_manifest(
        schema_version="1.8",
        type="worker",
        evals=[case, case, case],
        worker={
            "pitch": "Follows up with every patient and books consultations.",
            "role": {
                "base": "email_followup_assistant",
                "title": "clinic follow-up assistant",
                "duties": ["Follow up with patients", "Offer a consultation"],
            },
            "skills": [
                {
                    "id": "treatment_follow_up",
                    "name": "Treatment follow-up",
                    "description": "How to follow up after a question.",
                    "instructions": "TREATMENT.md",
                }
            ],
            "policies": [
                {
                    "id": "no_advice",
                    "name": "No clinical advice",
                    "summary": "Never give clinical advice; the dentist answers those questions.",
                }
            ],
            "voice": {
                "id": "warm_voice",
                "name": "Warm voice",
                "provider": "elevenlabs",
                "voice_id": "EXAVITQu4vr4xnSDxMaL",
                "languages": ["en"],
            },
        },
    )
    for k in ("runtime", "actions", "network"):
        worker.pop(k, None)
    worker["permissions"] = []
    r = validate_manifest(worker)
    assert r.errors == [] and "evals_missing" not in {w.code for w in r.warnings}, r.errors
    assert "schema_version_too_low" in {e.code for e in validate_manifest({**worker, "schema_version": "1.7"}).errors}
    w = worker["worker"]
    dup = {**worker, "worker": {**w, "voice": {**w["voice"], "id": "no_advice"}}}
    assert "duplicate_part_id" in {e.code for e in validate_manifest(dup).errors}
    both = {**worker, "worker": {**w, "role": {**w["role"], "voice": "other-voice"}}}
    assert "worker_voice_conflict" in {e.code for e in validate_manifest(both).errors}
