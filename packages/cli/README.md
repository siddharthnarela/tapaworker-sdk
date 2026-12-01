# @tapaworker/cli

The `tapaworker` command for building TapAworker resources in TypeScript or Python.

| Command | What it does |
|---|---|
| `create` | Scaffold from a template (interactive, or `--language --type --template --name --id --dir`) |
| `dev` | Watch, re-validate, rebuild; interactive prompt and web playground at http://localhost:4799 |
| `validate` | Schema + semantic rules + referenced files, with file:line and fix hints |
| `inspect` | Resolved manifest: actions, permissions, network, configuration |
| `docs` | Generate Markdown (`docs/ACTIONS.md`) |
| `test` | Standard report: Manifest, Action Registration, Input, Output, Permission, Security, Execution |
| `build` | Bundle (esbuild) or vendor (pip/uv, Lambda wheels) into `.tapaworker/build/artifact` |
| `package` | Test and write `dist/<id>-<version>.tapaworker.tgz` (SBOM, provenance, checksums; reproducible with `SOURCE_DATE_EPOCH`) |
| `configure` | Registry base URL and profiles |
| `login --token` / `logout` / `whoami` | Token storage in the OS keychain (encrypted-file fallback) |
| `publish` `search` `info` `versions` `deploy` `deployment-status` `rollback` | Exit 2: the registry is not available yet |

Global options: `--json` (machine output), `-C/--project <dir>`, `--verbose`, `--no-color`.
Exit codes: 0 ok, 1 failure, 2 not available yet, 64 usage.

Environment: `TAPAWORKER_PYTHON` (interpreter for Python projects; default `.venv` then `python3`),
`TAPAWORKER_CONFIG_DIR`, `TAPAWORKER_PROFILE`, `TAPAWORKER_BASE_URL`, `TAPAWORKER_TOKEN` (CI),
`TAPAWORKER_KEYRING=file`, `TAPAWORKER_CREDENTIALS_PASSPHRASE`, `SOURCE_DATE_EPOCH`.
