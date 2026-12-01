# Freshdesk helpdesk (Python REST integration)

Finds contacts and opens tickets in a workspace's [Freshdesk](https://developers.freshdesk.com/api/) account. It shows how to:

- authenticate with an API key: `auth.type: api_key` plus a `secret: true` configuration entry, read with `ctx.secrets.require(...)`. The SDK redacts the value from logs, errors and output;
- build a per-customer host (`acme.freshdesk.com`) from **validated** configuration, so that a bad value cannot point requests elsewhere. `network.allow: ["*.freshdesk.com"]` is a deliberate wildcard over a domain Freshdesk controls;
- separate read and write: `find_contact` needs `internet.read`, `create_ticket` needs `internet.write` and declares `side_effects: external`;
- map HTTP responses to standard errors (`UNAUTHORIZED`, `RATE_LIMITED` with `retryable: true`, `INVALID_INPUT` with Freshdesk's field errors);
- test everything with mocked HTTP (`fake_http`) and check that the API key never leaks.

## Configure and run

```bash
cp config.example.yaml config.yaml          # freshdesk_domain: your subdomain
cp .env.example .env                        # freshdesk_api_key=... (git-ignored; never commit it)
pip install -r requirements.txt tapaworker-testing
pytest
npx @tapaworker/cli test
```

`tapaworker test` reports two expected warnings: the wildcard host, and `create_ticket` acting outside the workspace without `requires_approval`. Opening a support ticket is low-harm and expected to run unattended. A resource that sends email or messages to customers would set `requires_approval: true`, and the security checker blocks it otherwise.
