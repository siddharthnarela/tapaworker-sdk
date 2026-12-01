import re

import pytest

USERS = "https://jsonplaceholder.typicode.com/users"


def user(i, name, company):
    return {
        "id": i,
        "name": name,
        "username": name.lower(),
        "email": f"{name.lower()}@example.com",
        "phone": "1-770-736-8031",
        "website": "example.org",
        "company": {"name": company},
    }


ALL = [
    user(1, "Leanne", "Romaguera-Crona"),
    user(2, "Ervin", "Deckow-Crist"),
    user(3, "Clementine", "Romaguera-Jacobson"),
]


def test_list_paginates_with_total(invoke, fake_http):
    route = fake_http.get(re.compile(r"/users\?"), json=ALL[:2], headers={"x-total-count": "3"})
    out = invoke("list", {"page": 1, "limit": 2}).assert_ok()
    assert [r["id"] for r in out["records"]] == [1, 2]
    assert out["next_page"] == 2 and out["total"] == 3
    assert route.calls[0].url.params["_limit"] == "2"


def test_list_last_page(invoke, fake_http):
    fake_http.get(re.compile(r"/users\?"), json=ALL[2:], headers={"x-total-count": "3"})
    assert invoke("list", {"page": 2, "limit": 2}).assert_ok()["next_page"] is None


def test_get_maps_record(invoke, fake_http):
    fake_http.get(f"{USERS}/1", json=ALL[0])
    record = invoke("get", {"id": 1}).assert_ok()["record"]
    assert record == {
        "id": 1,
        "name": "Leanne",
        "email": "leanne@example.com",
        "phone": "1-770-736-8031",
        "company": "Romaguera-Crona",
        "website": "example.org",
    }


def test_get_unknown_id(invoke, fake_http):
    fake_http.get(f"{USERS}/999", status=404, json={})
    invoke("get", {"id": 999}).assert_error("NOT_FOUND")


def test_search_matches_company_case_insensitively(invoke, fake_http):
    fake_http.get(USERS, json=ALL)
    out = invoke("search", {"query": "ROMAGUERA"}).assert_ok()
    assert [r["id"] for r in out["records"]] == [1, 3]


def test_search_query_too_short(invoke):
    invoke("search", {"query": "a"}).assert_error("INVALID_INPUT")


def test_upstream_returns_unexpected_shape(invoke, fake_http):
    fake_http.get(f"{USERS}/1", json={"id": 1})
    # The source broke its contract: the connector fails loudly instead of returning a partial record.
    assert invoke("get", {"id": 1}).error_code in ("INTERNAL", "INVALID_OUTPUT")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()


@pytest.mark.tapaworker_live
def test_live_get(invoke):
    assert invoke("get", {"id": 1}).assert_ok()["record"]["id"] == 1
