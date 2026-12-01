# {{resource_name}}

A TapAworker **tool** that calls a public HTTP API: [Open-Meteo](https://open-meteo.com) geocoding and weather forecasts. No API key is needed.

It shows the pattern for any keyless HTTP API:

- `permissions: [internet.read]` with `network.allow` listing the exact hosts;
- `ctx.fetch(...)` for every request. It enforces the allowlist, adds a trace header, and maps 429/5xx/timeouts to `RATE_LIMITED`/`UPSTREAM_ERROR`/`TIMEOUT`;
- `execution.retries` lets the platform retry these idempotent actions on retryable errors.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest                                         # uses fake_http, no network
TAPAWORKER_LIVE=1 pytest -m tapaworker_live    # one real call to Open-Meteo
python -m tapaworker invoke geocode --input '{"name": "Mumbai", "limit": 1}'
```

Tests never reach the network: `fake_http` serves canned responses, and any other real request fails the test.
