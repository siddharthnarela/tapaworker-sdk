from conftest import FAKE_TOKEN

ISSUES_URL = "https://api.github.com/repos/acme/website/issues"

RAW_ISSUE = {
    "number": 42,
    "title": "Checkout fails",
    "state": "open",
    "html_url": "https://github.com/acme/website/issues/42",
    "user": {"login": "asha"},
    "labels": [{"name": "bug"}],
    "created_at": "2026-11-30T10:00:00Z",
}
RAW_PR = {**RAW_ISSUE, "number": 43, "pull_request": {"url": "..."}}


def test_list_issues_uses_default_repository_and_skips_prs(invoke, fake_http):
    route = fake_http.get(ISSUES_URL, json=[RAW_ISSUE, RAW_PR])
    out = invoke("list_issues", {"limit": 5}).assert_ok()
    assert out["repository"] == "acme/website"
    assert [i["number"] for i in out["issues"]] == [42]
    assert out["issues"][0]["labels"] == ["bug"]
    assert route.calls[0].headers["authorization"] == f"Bearer {FAKE_TOKEN}"


def test_create_issue_posts_json(invoke, fake_http):
    route = fake_http.post(
        ISSUES_URL, status=201, json={"number": 7, "html_url": "https://github.com/acme/website/issues/7"}
    )
    out = invoke("create_issue", {"title": "New bug", "labels": ["bug"]}).assert_ok()
    assert out == {"number": 7, "url": "https://github.com/acme/website/issues/7"}
    assert fake_http.json_body(route.calls[0]) == {"title": "New bug", "body": "", "labels": ["bug"]}


def test_token_never_appears_in_logs_or_errors(invoke, fake_http):
    fake_http.post(ISSUES_URL, status=401, json={"message": "Bad credentials"})
    result = invoke("create_issue", {"title": "x"})
    result.assert_error("UNAUTHORIZED")
    assert FAKE_TOKEN not in str(result.raw)


def test_rate_limit_is_mapped(invoke, fake_http):
    fake_http.get(ISSUES_URL, status=403, headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1767225600"})
    err = invoke("list_issues", {}).assert_error("RATE_LIMITED")
    assert err["retryable"] is True


def test_unknown_repository(invoke, fake_http):
    fake_http.get("https://api.github.com/repos/acme/missing/issues", status=404, json={"message": "Not Found"})
    invoke("list_issues", {"repository": "acme/missing"}).assert_error("NOT_FOUND")


def test_missing_token(invoke):
    invoke("list_issues", {}, secrets={"github_token": ""}).assert_error("CONFIG_MISSING")


def test_repository_must_be_owner_slash_name(invoke):
    invoke("list_issues", {"repository": "https://github.com/acme/website"}).assert_error("INVALID_INPUT")


def test_create_needs_internet_write(invoke):
    invoke("create_issue", {"title": "x"}, permissions=["internet.read"]).assert_error("PERMISSION_DENIED")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
