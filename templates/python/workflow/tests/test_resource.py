LEAD = {"name": "  asha   rao ", "phone": "098765 43210"}


def test_known_customer(invoke, fake_resources):
    fake_resources.register("crm-lookup", "find_contact", {"found": True, "first_name": "Ashwini"})
    out = invoke("run", LEAD).assert_ok()
    assert out == {"greeting": "Welcome back, Ashwini!", "phone": "+919876543210", "known_customer": True}
    assert fake_resources.calls == [("crm-lookup", "find_contact", {"phone": "+919876543210"})]


def test_new_lead(invoke, fake_resources):
    fake_resources.register("crm-lookup", "find_contact", {"found": False, "first_name": None})
    out = invoke("run", LEAD).assert_ok()
    assert out["greeting"] == "Hi Asha, thanks for getting in touch!"
    assert out["known_customer"] is False


def test_crm_outage_does_not_block_the_greeting(invoke, fake_resources):
    fake_resources.fail("crm-lookup", "find_contact", "UPSTREAM_ERROR")
    result = invoke("run", LEAD)
    assert result.assert_ok()["known_customer"] is False
    assert "workflow step failed" in result.log_messages("warn")


def test_country_code_comes_from_config(invoke, fake_resources):
    fake_resources.register("crm-lookup", "find_contact", {"found": False})
    out = invoke("run", {"name": "Sam", "phone": "(415) 555-0100"}, config={"default_country_code": "1"}).assert_ok()
    assert out["phone"] == "+14155550100"


def test_bad_phone_fails_the_workflow(invoke):
    invoke("run", {"name": "Sam", "phone": "call me maybe"}).assert_error("INVALID_INPUT")


def test_normalise_lead_directly(invoke):
    out = invoke("normalise_lead", {"name": "jo", "phone": "+44 20 7946 0958"}).assert_ok()
    assert out == {"name": "Jo", "first_name": "Jo", "phone": "+442079460958"}


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
