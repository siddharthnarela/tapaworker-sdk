# @tapaworker/cli

The `tapaworker` command for building TapAworker resources in TypeScript or Python.

| Command | What it does |
|---|---|
| `create` | Scaffold from a template: guided in a terminal (what you are building, template, language, name, folder, install now?), or `--language --type --template --name --id --dir --install` |
| `dev` | Watch, re-validate, rebuild; interactive prompt and web playground at http://localhost:4799 |
| `validate` | Schema + semantic rules + referenced files, with file:line and fix hints |
| `inspect` | Resolved manifest: actions, permissions, network, configuration |
| `docs` | Generate Markdown (`docs/ACTIONS.md`) |
| `test` | Standard report: Manifest, Action Registration, Input, Output, Permission, Security, Execution |
| `build` | Bundle (esbuild) or vendor (pip/uv, Lambda wheels) into `.tapaworker/build/artifact` |
| `package` | Test and write `dist/<id>-<version>.tapaworker.tgz` (SBOM, provenance, checksums; reproducible with `SOURCE_DATE_EPOCH`) |
| `configure` | Registry base URL and profiles (`default` = https://api.tapaworker.in/registry, `staging` built in) |
| `login --token` / `logout` / `whoami` | Verify a developer token (`twp_…`) and store it in the OS keychain (encrypted-file fallback); show identity, scopes, expiry |
| `publish [artifact] [--request] [--notes] [--wait] [--skip-local-checks]` | Local checks, checksum-verified upload, submit, follow validation |
| `status` `versions` `info` `search` | Submission state and report; versions; details; search published resources |
| `deprecate` `yank` | Lifecycle of your own versions (`yank` is irreversible and needs `--yes` without a terminal) |
| `requests list\|show\|claim\|release` | Missing-resource requests from TapAworker |
| `deploy` `deployment-status` `rollback` | Exit 2: deployment is done by TapAworker, not by developers |

Global options: `--json` (machine output), `-C/--project <dir>`, `--verbose`, `--no-color`.
In a terminal: a header with the version, step spinners with timings, ✓/✗ summaries, a **Next** box and `fix:` hints on
errors. In pipes and CI: the same lines without spinners or boxes. `--json` output and exit codes are unaffected.
Exit codes: 0 ok, 1 failure, 2 not available, 64 usage. Registry API: `spec/registry-api.yaml` (typed client in `src/lib/registry-client.ts`).

Environment: `TAPAWORKER_PYTHON` (interpreter for Python projects; default `.venv` then `python3`),
`TAPAWORKER_CONFIG_DIR`, `TAPAWORKER_PROFILE`, `TAPAWORKER_BASE_URL`, `TAPAWORKER_TOKEN` (CI),
`TAPAWORKER_KEYRING=file`, `TAPAWORKER_CREDENTIALS_PASSPHRASE`, `SOURCE_DATE_EPOCH`.
