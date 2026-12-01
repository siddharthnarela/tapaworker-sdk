import base64
import json
import re

from conftest import FAKE_API_KEY

BASE = "https://acme.freshdesk.com/api/v2"
CONTACTS = re.compile(r"^https://acme\.freshdesk\.com/api/v2/contacts\?")


def test_find_contact_sends_basic_auth_and_lowercased_email(invoke, fake_http):
    route = fake_http.get(CONTACTS, json=[{"id": 7, "name": "Priya Sharma", "company_id": 3}])
    out = invoke("find_contact", {"email": "Priya@Example.com"}).assert_ok()
    assert out == {"found": True, "contact_id": 7, "name": "Priya Sharma", "company_id": 3}
    req = route.calls[0]
    assert req.url.params["email"] == "priya@example.com"
    assert req.headers["authorization"] == "Basic " + base64.b64encode(f"{FAKE_API_KEY}:X".encode()).decode()


def test_find_contact_not_found(invoke, fake_http):
    fake_http.get(CONTACTS, json=[])
    assert invoke("find_contact", {"email": "nobody@example.com"}).assert_ok()["found"] is False


def test_create_ticket_posts_payload_with_default_priority(invoke, fake_http):
    route = fake_http.post(f"{BASE}/tickets", status=201, json={"id": 1042, "status": 2})
    out = invoke(
        "create_ticket", {"email": "priya@example.com", "subject": "Invoice link broken", "description": "Error 500"}
    ).assert_ok()
    assert out == {"ticket_id": 1042, "url": "https://acme.freshdesk.com/a/tickets/1042", "status": "open"}
    body = json.loads(route.calls[0].content)
    assert body["priority"] == 2 and body["email"] == "priya@example.com" and body["status"] == 2


def test_api_key_never_leaks(invoke, fake_http):
    fake_http.post(f"{BASE}/tickets", status=401, json={"code": "invalid_credentials"})
    result = invoke("create_ticket", {"email": "a@b.co", "subject": "Hello", "description": "x"})
    result.assert_error("UNAUTHORIZED")
    assert FAKE_API_KEY not in json.dumps(result.raw)


def test_validation_errors_and_rate_limits_are_mapped(invoke, fake_http):
    fake_http.post(f"{BASE}/tickets", status=400, json={"errors": [{"field": "email", "message": "invalid"}]})
    err = invoke("create_ticket", {"email": "a@b.co", "subject": "Hello", "description": "x"}).assert_error(
        "INVALID_INPUT"
    )
    assert err["details"]["errors"][0]["field"] == "email"
    fake_http.get(CONTACTS, status=429, headers={"retry-after": "30"})
    assert invoke("find_contact", {"email": "a@b.co"}).assert_error("RATE_LIMITED")["retryable"] is True


def test_rejects_a_domain_that_could_redirect_requests(invoke, fake_http):
    invoke("find_contact", {"email": "a@b.co"}, config={"freshdesk_domain": "evil.com/x?"}).assert_error(
        "CONFIG_MISSING"
    )
    assert fake_http.requests == []


def test_missing_api_key(invoke):
    invoke("find_contact", {"email": "a@b.co"}, secrets={"freshdesk_api_key": ""}).assert_error("CONFIG_MISSING")


def test_create_needs_internet_write(invoke):
    invoke(
        "create_ticket", {"email": "a@b.co", "subject": "Hello", "description": "x"}, permissions=["internet.read"]
    ).assert_error("PERMISSION_DENIED")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
