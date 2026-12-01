import base64

DOC = """# Refund policy

Refunds are processed within 5 business days.

## Exceptions

Sale items are final.
Gift cards cannot be refunded.

## Contact

Write to support@example.com.
"""


def process(invoke, content, mime="text/markdown", **options):
    payload = {"document": {"content": content, "mime_type": mime}}
    if options:
        payload["options"] = options
    return invoke("process", payload)


def test_chunks_follow_headings(invoke):
    out = process(invoke, DOC, max_chars=200).assert_ok()
    paths = [c["metadata"]["heading_path"] for c in out["chunks"]]
    assert paths == [["Refund policy"], ["Refund policy", "Exceptions"], ["Refund policy", "Contact"]]
    assert out["metadata"]["title"] == "Refund policy"
    assert out["metadata"]["headings"] == ["Refund policy", "Exceptions", "Contact"]


def test_offsets_point_into_the_original(invoke):
    out = process(invoke, DOC, max_chars=200).assert_ok()
    for c in out["chunks"]:
        assert DOC[c["start"] : c["end"]] == c["text"]


def test_long_paragraph_is_split_with_overlap(invoke):
    text = " ".join(f"word{i}" for i in range(400))  # ~3,200 characters, one block
    out = process(invoke, text, mime="text/plain", max_chars=500, overlap=50).assert_ok()
    chunks = out["chunks"]
    assert len(chunks) > 6
    assert all(len(c["text"]) <= 500 for c in chunks)
    assert chunks[1]["start"] < chunks[0]["end"]  # overlap
    assert chunks[-1]["end"] == len(text)


def test_ids_are_stable(invoke):
    a = process(invoke, DOC).assert_ok()["chunks"]
    b = process(invoke, DOC).assert_ok()["chunks"]
    assert [c["id"] for c in a] == [c["id"] for c in b]


def test_plain_text_ignores_hash_lines(invoke):
    out = process(invoke, "# not a heading in plain text\n\nbody", mime="text/plain").assert_ok()
    assert out["metadata"]["headings"] == []


def test_base64_content(invoke):
    encoded = base64.b64encode(DOC.encode()).decode()
    out = invoke(
        "process", {"document": {"content": encoded, "encoding": "base64", "mime_type": "text/markdown"}}
    ).assert_ok()
    assert out["metadata"]["characters"] == len(DOC)


def test_rejects_unaccepted_mime_type(invoke):
    err = process(invoke, "%PDF-1.7", mime="application/pdf").assert_error("INVALID_INPUT")
    assert "accepts" in err["details"]


def test_rejects_bad_base64(invoke):
    invoke("process", {"document": {"content": "***", "encoding": "base64", "mime_type": "text/plain"}}).assert_error(
        "INVALID_INPUT"
    )


def test_document_metadata_is_copied_to_chunks(invoke):
    out = invoke(
        "process", {"document": {"content": "hello", "mime_type": "text/plain", "metadata": {"lang": "en"}}}
    ).assert_ok()
    assert out["chunks"][0]["metadata"] == {"lang": "en", "heading_path": []}


def test_conformance(tapaworker_conformance):
    tapaworker_conformance.assert_passes()
