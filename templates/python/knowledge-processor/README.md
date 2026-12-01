# {{resource_name}}

A TapAworker **knowledge processor**. It turns a document into chunks and metadata, which the platform stores in the workspace knowledge base. Workers then find them through `ctx.knowledge.search`.

- The manifest declares `accepts` (MIME types) and `produces` (`chunks`, `metadata`), and an action with id `process`.
- `process` implements the standard document contract from SPEC.md §2.7: `{document: {content, encoding, mime_type, ...}, options}` in, `{chunks, metadata}` out.
- Chunks are heading-aware for Markdown. Each chunk carries its `heading_path` and exact character offsets (`start`, `end`), and chunk ids are deterministic, so re-processing a document gives the same ids.
- Unaccepted MIME types and undecodable content fail with `INVALID_INPUT`.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest
python -m tapaworker invoke process --input '{"document": {"content": "# Hi\n\nBody", "mime_type": "text/markdown"}}'
```

To support another format (for example PDF), add its MIME type to `accepts`, then convert to text in `_decode` before chunking.
