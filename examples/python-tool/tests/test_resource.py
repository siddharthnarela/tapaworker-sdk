import pytest

ARTICLE = """<!doctype html><html><head>
<title>Currency - Wikipedia</title>
<meta name="description" content="A currency is a standardized form of money.">
</head><body>
<nav><p>Navigation links are not part of the article text at all.</p></nav>
<p>A currency is a standardized form of money, usually issued by a government. It is generally accepted as a medium of exchange.
Currencies may be classified as fiat or commodity money. Some currencies are used in more than one country!</p>
<p>Short.</p>
<script>var p = "<p>not text</p>";</script>
</body></html>"""

URL = "https://en.wikipedia.org/wiki/Currency"


def test_summarises_title_description_and_first_sentences(invoke, fake_http):
    fake_http.get(URL, text=ARTICLE, headers={"content-type": "text/html; charset=utf-8"})
    out = invoke("summarize_page", {"url": URL, "max_sentences": 2}).assert_ok()
    assert out["title"] == "Currency - Wikipedia"
    assert out["description"] == "A currency is a standardized form of money."
    assert out["summary"] == (
        "A currency is a standardized form of money, usually issued by a government. "
        "It is generally accepted as a medium of exchange."
    )
    assert out["word_count"] == 40
    assert out["url"] == URL


def test_uses_configured_default_sentence_count(invoke, fake_http):
    fake_http.get(URL, text=ARTICLE, headers={"content-type": "text/html"})
    out = invoke("summarize_page", {"url": URL}, config={"max_sentences": 1}).assert_ok()
    assert out["summary"] == "A currency is a standardized form of money, usually issued by a government."


def test_hosts_outside_the_allowlist_are_refused(invoke, fake_http):
    # No route is registered: ctx.fetch must refuse before any request is attempted.
    invoke("summarize_page", {"url": "https://evil.example.net/"}).assert_error("PERMISSION_DENIED")
    assert fake_http.requests == []


def test_plain_http_is_rejected_by_the_schema(invoke):
    invoke("summarize_page", {"url": "http://en.wikipedia.org/wiki/Currency"}).assert_error("INVALID_INPUT")


def test_non_html_is_invalid_input(invoke, fake_http):
    fake_http.get(URL, json={"not": "html"})
    invoke("summarize_page", {"url": URL}).assert_error("INVALID_INPUT")


def test_upstream_errors_are_mapped(invoke, fake_http):
    fake_http.get(URL, status=404, text="gone")
    invoke("summarize_page", {"url": URL}).assert_error("NOT_FOUND")
    fake_http.get("https://example.com/", status=503, text="down")
    err = invoke("summarize_page", {"url": "https://example.com/"}).assert_error("UPSTREAM_ERROR")
    assert err["retryable"] is True


def test_denied_without_internet_read(invoke):
    invoke("summarize_page", {"url": URL}, permissions=[]).assert_error("PERMISSION_DENIED")


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()


@pytest.mark.tapaworker_live
def test_live_example_dot_com(invoke):
    out = invoke("summarize_page", {"url": "https://example.com/"}).assert_ok()
    assert out["title"] == "Example Domain"
