# {{resource_name}}

A TapAworker **knowledge processor**: it turns documents into chunks and metadata for the workspace knowledge base.

```yaml
type: knowledge_processor
accepts: [text/plain, text/markdown, text/html]   # anything else is rejected with INVALID_INPUT
produces: [chunks, metadata]
```

The `process` action uses the standard shape from the spec:

- input `{document: {content, encoding?, mime_type, source_uri?, title?, metadata?}, options?}`
- output `{chunks: [{id, text, index, start, end, metadata}], metadata}` (add `facts` and `produces: [facts]` if
  you extract them)

Chunks are heading-aware (Markdown `#` headings, HTML `<h1>`-`<h6>`), stay under `max_chunk_chars`, overlap by
`overlap_chars`, and carry `start`/`end` offsets into the normalised text. Processing is pure computation
(`side_effects: none`), so `tapaworker test` also runs the manifest examples.

## Develop

```bash
tapaworker dev
tapaworker test
tapaworker package
```
