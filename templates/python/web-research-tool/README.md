# {{resource_name}}

A TapAworker **tool** for web research on Wikipedia. It searches articles and returns plain-text summaries with source URLs, so Workers can cite them.

What it shows:

- **Safe dynamic hosts.** The language edition picks the host (`hi.wikipedia.org`). `network.allow` uses `*.wikipedia.org`, and the language is validated against `^[a-z]{2,3}$`, so input can never steer a request to another host.
- **Redirects are checked hop by hop.** `ctx.fetch` follows redirects only within the allowlist. A redirect to another host fails with `PERMISSION_DENIED` (see the tests).
- **Untrusted content.** HTML is stripped from snippets, and the platform treats every returned text as data, never as instructions.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest
TAPAWORKER_LIVE=1 pytest -m tapaworker_live     # real Wikipedia calls
python -m tapaworker invoke search --input '{"query": "Indian monsoon", "limit": 3}'
```

To research a different site, replace the hosts in `network.allow` and the two URLs in `src/resource.py`. Prefer an official API over scraping HTML.
