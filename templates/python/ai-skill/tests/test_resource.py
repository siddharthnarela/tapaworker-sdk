import pytest


@pytest.mark.parametrize(
    ("lead", "grade", "missing"),
    [
        ({"budget_confirmed": True, "authority": "decision_maker", "need": "strong", "timeline_days": 10}, "A", []),
        ({"budget_confirmed": True, "authority": "influencer", "need": "some", "timeline_days": 60}, "B", []),
        ({"budget_confirmed": False, "authority": "influencer", "need": "none", "timeline_days": 400}, "D", []),
        ({}, "D", ["budget", "authority", "need", "timeline"]),
    ],
)
def test_score_lead(invoke, lead, grade, missing):
    out = invoke("score_lead", lead).assert_ok()
    assert out["grade"] == grade
    assert out["missing"] == missing


def test_next_question_follows_first_gap(invoke):
    out = invoke("score_lead", {"budget_confirmed": True}).assert_ok()
    assert out["next_question"] == "Who else will be involved in deciding on this?"


def test_rejects_unknown_authority_value(invoke):
    invoke("score_lead", {"authority": "ceo"}).assert_error("INVALID_INPUT")


def test_find_answer_searches_knowledge(invoke, fake_knowledge):
    fake_knowledge.add(
        "Our pricing includes onboarding and support; annual plans get two months free.", source="pricing.md"
    )
    fake_knowledge.add("We store data in AWS Mumbai.", source="security.md")
    out = invoke("find_answer", {"question": "Why is the pricing so high?"}).assert_ok()
    assert out["found"] is True
    assert out["answers"][0]["source"] == "pricing.md"


def test_find_answer_nothing_found(invoke):
    assert invoke("find_answer", {"question": "Do you sell boats?"}).assert_ok() == {"answers": [], "found": False}


def test_find_answer_needs_knowledge_read(invoke):
    invoke("find_answer", {"question": "pricing?"}, permissions=[]).assert_error("PERMISSION_DENIED")


def test_instructions_ship_with_the_skill(harness):
    assert harness.manifest["instructions"] == "SKILL.md"
    assert (harness.project_dir / "SKILL.md").read_text().startswith("# Lead qualification")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
