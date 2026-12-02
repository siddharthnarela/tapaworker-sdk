"""FakeCRM / FakeEmail / FakeCalendar / FakeKnowledge writes / FakeGateway, through the harness and over a socket."""

from __future__ import annotations

import asyncio
import textwrap
from pathlib import Path

import httpx
import pytest
import yaml
from tapaworker import Services
from tapaworker.platform import gateway_services
from tapaworker_testing import (
    FakeCalendar,
    FakeCRM,
    FakeEmail,
    FakeGateway,
    FakeKnowledge,
    FakePlatform,
    ResourceHarness,
    network_guard,
    run_platform_suite,
    run_template_suite,
)

CODE = """
from tapaworker import ActionContext, Resource
resource = Resource()

@resource.action("follow_up")
async def follow_up(input, ctx: ActionContext):
    [contact] = await ctx.crm.contacts.search(email=input["email"])
    mail = await ctx.email.send([input["email"]], "Following up", f"Hi {contact['firstname']}")
    await ctx.crm.notes.create(contact["id"], "Follow-up sent")
    slots = await ctx.calendar.availability("2026-12-07", "2026-12-08")
    booking = await ctx.calendar.bookings.create(slots[0], {"name": "Asha", "email": input["email"], "time_zone": "Asia/Kolkata"})
    doc = await ctx.knowledge.add_document("Call notes", "Asha wants a demo")
    return {"sent": mail["sent"], "captured": mail["captured"], "uid": booking["uid"], "doc": doc["document_id"]}
"""

PERMS = ["crm.write", "email.send", "calendar.write", "knowledge.write"]


def make_project(root: Path) -> Path:
    manifest = {
        "schema_version": "1.1",
        "id": "follow-up",
        "name": "Follow up",
        "description": "Follows a lead up for the tests.",
        "version": "1.0.0",
        "type": "tool",
        "author": {"name": "Tests"},
        "license": "MIT",
        "runtime": {"language": "python", "version": "3.12", "entry": "src/resource.py"},
        "permissions": PERMS,
        "actions": [
            {
                "id": "follow_up",
                "name": "Follow up",
                "description": "Follows a lead up by email.",
                "input_schema": {"type": "object", "properties": {"email": {"type": "string"}}, "required": ["email"]},
                "output_schema": {"type": "object"},
                "permissions": PERMS,
                "side_effects": "external",
                "idempotent": False,
                "risk": "high",
                "requires_approval": True,
            }
        ],
    }
    (root / "src").mkdir(parents=True)
    (root / "tapaworker.resource.yaml").write_text(yaml.safe_dump(manifest, sort_keys=False))
    (root / "src" / "resource.py").write_text(textwrap.dedent(CODE))
    return root


def test_harness_with_platform_fakes(tmp_path: Path):
    platform = FakePlatform(slots=["2026-12-07T04:30:00Z"])
    crm, email, cal = FakeCRM(platform), FakeEmail(platform), FakeCalendar(platform)
    crm.add_contact(id="c_1", email="asha@example.com", firstname="Asha")
    knowledge = FakeKnowledge()
    h = ResourceHarness(make_project(tmp_path), platform=platform, knowledge=knowledge)
    out = h.invoke("follow_up", {"email": "asha@example.com"}).assert_ok()
    assert out == {"sent": 1, "captured": 0, "uid": cal.bookings[0]["uid"], "doc": "doc-added-1"}
    assert [e["to"] for e in email.sent] == ["asha@example.com"]
    assert crm.notes[0]["contact_id"] == "c_1"
    assert knowledge.added[0]["title"] == "Call notes"
    assert [c.op for c in crm.calls] == ["crm/contacts/search", "crm/notes"]
    # A missing permission is refused before the code runs; safe mode captures external email.
    h.invoke("follow_up", {"email": "asha@example.com"}, permissions=["crm.write"]).assert_error("PERMISSION_DENIED")
    platform.safe_mode = True
    platform.slots.append("2026-12-08T04:30:00Z")
    assert h.invoke("follow_up", {"email": "asha@example.com"}).assert_ok()["captured"] == 1


def test_fake_gateway_is_a_strict_proxy():
    platform = FakePlatform(contacts=[{"id": "c_1", "email": "asha@example.com"}])
    with FakeGateway(platform) as gw, network_guard([]):
        # The gateway host is exempt from the network guard: it is reached through the proxy.
        services = Services(**gateway_services(gw.url, gw.proxy_url, gw.token))
        assert services.crm is not None
        origin_form = httpx.post(f"{gw.proxy_url}/v1/crm/contacts/search", json={})
        assert origin_form.status_code == 403
        bad_token = gateway_services(gw.url, gw.proxy_url, "wrong")
        from tapaworker import errors as E

        class Ctx:
            invocation_id, task_id, trace_id = "inv", None, "tr"

            def remaining_seconds(self) -> float:
                return 5.0

        with pytest.raises(E.PermissionDeniedError) as info:
            asyncio.run(bad_token["crm"].get_contact("c_1", context=Ctx()))  # type: ignore[arg-type]
        assert info.value.details["reason"] == "token_invalid"
        assert asyncio.run(services.crm.get_contact("c_1", context=Ctx()))["id"] == "c_1"  # type: ignore[arg-type]


def test_bundled_platform_and_template_fixtures_pass():
    assert all(r["status"] == "passed" for r in run_platform_suite())
    assert all(r["status"] == "passed" for r in run_template_suite())
