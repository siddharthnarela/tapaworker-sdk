# {{resource_name}}

A TapAworker **integration** with Google Calendar over **OAuth 2.0**. It lists events and books meetings.

The pattern for OAuth integrations:

- `auth.type: oauth2` declares the provider and the smallest scope that works (`calendar.events`).
- When a workspace connects Google, the platform runs the consent flow, stores and refreshes the tokens, and injects the current access token as the secret `oauth_access_token`. Your code never handles refresh tokens or client secrets.
- `create_event` is **idempotent**: the Google event id is derived from `idempotency_key`, so a retried call returns the existing event (`created: false`) instead of booking twice.
- 401 maps to `UNAUTHORIZED`, which tells the platform to refresh or reconnect.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest
```

To try it against a real calendar locally, put a short-lived token in `.env` (see `.env.example`), then run:

```bash
python -m tapaworker invoke list_events --input '{"time_min": "2026-12-02T00:00:00Z", "time_max": "2026-12-03T00:00:00Z"}'
```
