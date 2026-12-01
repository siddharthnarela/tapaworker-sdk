# {{resource_name}}

A TapAworker **integration** that uses **OAuth 2.0** (Google Calendar). Workers use it to check availability and
book meetings.

| Action | Permissions | Side effects | What it does |
|---|---|---|---|
| `list_events` | `calendar.read`, `internet.read` | read | Events between two times |
| `create_event` | `calendar.write`, `internet.write` | external | Books a meeting and invites attendees |

## How OAuth works here

```yaml
auth:
  type: oauth2
  oauth2:
    provider: google
    scopes: [https://www.googleapis.com/auth/calendar.events]
```

When a workspace installs the resource, the platform runs the consent flow for these scopes, stores and refreshes
the tokens, and passes the current access token to every invocation as the secret `oauth_access_token`. The code
reads it with `ctx.secrets.require("oauth_access_token")`. Request the narrowest scopes that work: reviewers
check them.

For another provider, change `provider` (or use `custom` with `authorize_url` and `token_url`), the scopes, the
host in `network.allow` and the API calls.

## Local runs

Copy `.env.example` to `.env` and paste a short-lived access token (for example from the Google OAuth
Playground). `.env` is git-ignored; never commit tokens. Unit tests use a fake token and a fake fetch.

```bash
tapaworker dev
tapaworker test
tapaworker package
```
