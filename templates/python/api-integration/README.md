# {{resource_name}}

A TapAworker **integration** with the GitHub REST API. It lists issues and creates issues, authenticated with a personal access token.

The pattern for API-key integrations:

- `auth.type: api_key` plus a **secret** configuration entry (`github_token`). The platform stores it encrypted and injects it into `secrets`. The SDK redacts it from logs, errors and output.
- The read action needs `internet.read`; the write action needs `internet.write`, and it is marked `side_effects: external`, `idempotent: false`.
- Upstream errors are mapped to standard codes: 401 to `UNAUTHORIZED`, 404 to `NOT_FOUND`, GitHub's rate-limit 403 to `RATE_LIMITED`.

## Configure

| Key | Secret | Where to get it |
|---|---|---|
| `github_token` | yes | GitHub > Settings > Developer settings > Fine-grained tokens. Grant "Issues: read and write" on the repositories you need |
| `default_repository` | no | `owner/name`, used when an action gets no `repository` |

For local runs, copy `.env.example` to `.env` and `config.example.yaml` to `config.yaml`.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest
python -m tapaworker invoke list_issues --input '{"repository": "octocat/hello-world", "limit": 3}'
```
