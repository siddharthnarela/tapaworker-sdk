# {{resource_name}}

A TapAworker **integration** with a REST API that authenticates with an API key. It uses a fictional helpdesk
API at `api.helpdesk.example.com`; replace the host, paths and schemas with your service's.

| Action | Permissions | Side effects | What it does |
|---|---|---|---|
| `list_tickets` | `internet.read` | read | Lists tickets, filtered by status or requester |
| `create_ticket` | `internet.write` | external | Opens a ticket; idempotent with `idempotency_key` |

## Configuration

| Key | Secret | Required | Purpose |
|---|---|---|---|
| `api_key` | yes | yes | The service's API key |
| `default_priority` | no | no | Priority when the caller sets none |

The workspace enters `api_key` when it installs the resource; the platform stores it encrypted and passes it in
`secrets`. For local runs, copy `.env.example` to `.env` (git-ignored) and `config.example.yaml` to
`config.yaml`. The SDK redacts secret values from logs, errors and output.

## Adapting it

1. Put your API's host in `network.allow` and `API_BASE` (`src/client.ts`).
2. Model each endpoint as an action with input/output schemas (zod in code, JSON Schema in `schemas/`).
3. Give each action the least permission it needs, and the matching `side_effects`
   (`internet.write` means `external`). Set `risk: high` and `requires_approval: true` for actions that move
   money, delete data or message many people.
4. Make writes idempotent where the API allows (an idempotency key), so the platform can retry them safely.

## Develop

```bash
cp .env.example .env     # then add a real key for tapaworker dev
tapaworker dev
tapaworker test          # unit tests use a fake fetch and a fake key
tapaworker package
```
