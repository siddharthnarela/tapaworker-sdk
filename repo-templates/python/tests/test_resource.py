def test_counts_words_and_sentences(invoke):
    out = invoke("analyze_text", {"text": "One two three. Four five!"}).assert_ok()
    assert out["words"] == 5
    assert out["sentences"] == 2
    assert out["characters"] == 25


def test_top_words_skip_stopwords_and_sort_by_count(invoke):
    out = invoke("analyze_text", {"text": "the cat and the cat and a dog", "top": 2}).assert_ok()
    assert out["top_words"] == [{"word": "cat", "count": 2}, {"word": "dog", "count": 1}]


def test_reading_time_uses_words_per_minute(invoke):
    out = invoke("analyze_text", {"text": "word " * 300, "words_per_minute": 300}).assert_ok()
    assert out["reading_time_seconds"] == 60.0


def test_rejects_empty_text(invoke):
    invoke("analyze_text", {"text": ""}).assert_error("INVALID_INPUT")


def test_rejects_wrong_type(invoke):
    invoke("analyze_text", {"text": "hi", "top": "many"}).assert_error("INVALID_INPUT")


def test_rejects_unknown_field(invoke):
    invoke("analyze_text", {"text": "hi", "admin": True}).assert_error("INVALID_INPUT")


def test_logs_are_structured(invoke):
    result = invoke("analyze_text", {"text": "hello world"})
    assert result.logs[0]["message"] == "analysed text"
    assert result.logs[0]["fields"] == {"words": 2}


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
