# Web page summary (Python tool)

Fetches a page from an allowed site and returns its title, meta description, word count and a short extractive summary. It uses only the standard library's `html.parser`. It shows how to:

- fetch with `await ctx.fetch(url)`, which only reaches the hosts in `network.allow` (`*.wikipedia.org`, `docs.python.org`, `example.com`). Any other URL fails with `PERMISSION_DENIED` before a request is made;
- reject `http://` URLs in the input schema;
- read an optional setting with `ctx.config.get("max_sentences", 3)`;
- test with the `invoke` and `fake_http` pytest fixtures from `tapaworker-testing`, plus a `tapaworker_live` test that only runs with `TAPAWORKER_LIVE=1`.

## Run it

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt tapaworker-testing
pytest                                     # unit tests + conformance suite
TAPAWORKER_LIVE=1 pytest -m tapaworker_live
npx @tapaworker/cli validate
npx @tapaworker/cli test
npx @tapaworker/cli package                # dist/page-summary-1.0.0.tapaworker.tgz
```

To summarise other sites, add their exact hostnames to `network.allow`. Keep the list short: reviewers and workspace admins see it.
