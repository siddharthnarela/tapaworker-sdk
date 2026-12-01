import re

import pytest

SEARCH = re.compile(r"^https://en\.wikipedia\.org/w/api\.php\?")
SUMMARY = "https://en.wikipedia.org/api/rest_v1/page/summary/Monsoon_of_South_Asia"


def test_search_strips_html_and_builds_urls(invoke, fake_http):
    route = fake_http.get(
        SEARCH,
        json={
            "query": {
                "search": [
                    {
                        "title": "Monsoon of South Asia",
                        "snippet": 'The <span class="searchmatch">monsoon</span> &amp; rains',
                    }
                ]
            }
        },
    )
    out = invoke("search", {"query": "monsoon", "limit": 1}).assert_ok()
    assert out["results"] == [
        {
            "title": "Monsoon of South Asia",
            "snippet": "The monsoon & rains",
            "url": "https://en.wikipedia.org/wiki/Monsoon_of_South_Asia",
        }
    ]
    assert route.calls[0].url.params["srsearch"] == "monsoon"


def test_language_selects_the_host(invoke, fake_http):
    fake_http.get(re.compile(r"^https://hi\.wikipedia\.org/w/api\.php\?"), json={"query": {"search": []}})
    assert invoke("search", {"query": "मानसून", "language": "hi"}).assert_ok() == {"results": []}


def test_default_language_from_config(invoke, fake_http):
    fake_http.get(re.compile(r"^https://ta\.wikipedia\.org/"), json={"query": {"search": []}})
    invoke("search", {"query": "rain"}, config={"default_language": "ta"}).assert_ok()


def test_language_cannot_steer_the_host(invoke):
    invoke("search", {"query": "x y", "language": "evil.com/"}).assert_error("INVALID_INPUT")
    invoke("search", {"query": "x y"}, config={"default_language": "attacker.example#"}).assert_error("INVALID_INPUT")


def test_summary(invoke, fake_http):
    fake_http.get(
        SUMMARY,
        json={
            "title": "Monsoon of South Asia",
            "description": "Seasonal wind pattern",
            "extract": "The monsoon brings most of India's rain.",
            "type": "standard",
            "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Monsoon_of_South_Asia"}},
        },
    )
    out = invoke("get_summary", {"title": "Monsoon of South Asia"}).assert_ok()
    assert out["summary"].startswith("The monsoon")
    assert out["disambiguation"] is False


def test_summary_follows_same_host_redirects(invoke, fake_http):
    fake_http.get(
        "https://en.wikipedia.org/api/rest_v1/page/summary/monsoon", status=302, headers={"location": "Monsoon"}
    )
    fake_http.get(
        "https://en.wikipedia.org/api/rest_v1/page/summary/Monsoon",
        json={"title": "Monsoon", "extract": "Seasonal winds."},
    )
    result = invoke("get_summary", {"title": "monsoon"})
    assert result.assert_ok()["title"] == "Monsoon"
    assert result.usage["external_calls"] == 2


def test_redirect_off_the_allowlist_is_blocked(invoke, fake_http):
    fake_http.get(SUMMARY, status=302, headers={"location": "https://evil.example.com/steal"})
    invoke("get_summary", {"title": "Monsoon of South Asia"}).assert_error("PERMISSION_DENIED")


def test_missing_article(invoke, fake_http):
    fake_http.get("https://en.wikipedia.org/api/rest_v1/page/summary/Nope_nope", status=404, json={"type": "not_found"})
    invoke("get_summary", {"title": "Nope nope"}).assert_error("NOT_FOUND")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()


@pytest.mark.tapaworker_live
def test_live_search_and_summary(invoke):
    hits = invoke("search", {"query": "Bengaluru", "limit": 1}).assert_ok()["results"]
    assert hits
    summary = invoke("get_summary", {"title": hits[0]["title"]}).assert_ok()
    assert summary["url"].startswith("https://en.wikipedia.org/")
