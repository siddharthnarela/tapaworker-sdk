# Python templates

Starter projects for `tapaworker init --language python --template <name>`. `templates.json` lists them.

| Template | Type | Shows |
|---|---|---|
| `basic-tool` | tool | Pure computation, Pydantic models, examples executed by the report |
| `http-api-tool` | tool | Keyless public API (Open-Meteo), `ctx.fetch`, retries |
| `api-integration` | integration | API-key auth (GitHub), secrets, read and write actions, error mapping |
| `oauth-integration` | integration | OAuth 2.0 (Google Calendar), platform-injected token, idempotent writes |
| `ai-skill` | skill | `SKILL.md` instructions plus deterministic and knowledge-search actions |
| `workflow` | workflow | Steps over local actions and another registry resource |
| `data-connector` | data_connector | REST list/get/search in plain JSON Schema style (no Pydantic) |
| `database-connector` | data_connector | Read-only SQL for PostgreSQL and SQLite, sync handlers |
| `knowledge-processor` | knowledge_processor | The standard `process` contract: heading-aware chunks |
| `web-research-tool` | tool | Wikipedia research, safe dynamic hosts, redirect checks |

## Rendering

Replace exactly these tokens in every text file: `{{resource_id}}`, `{{resource_name}}`, `{{author_name}}`. Do not use a general template engine. Workflow manifests contain runtime templates such as `{{ input.name }}`, which must stay as they are. Copy dotfiles too (`.gitignore`, `.env.example`). `tapaworker_testing.render_template()` is the reference implementation.

Every template, once rendered, passes its own tests, the generic conformance suite and the review report. `packages/python-testing/tests/test_templates.py` checks all three.
