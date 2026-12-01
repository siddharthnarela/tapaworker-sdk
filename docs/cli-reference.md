# CLI reference: `tapaworker`

```bash
npm install --global @tapaworker/cli      # or: npx @tapaworker/cli <command>
```

## Global options

| Option | Meaning |
|---|---|
| `--json` | Machine-readable JSON output (for CI and scripts) |
| `-C, --project <dir>` | Project directory. Default: found by walking up from the current directory to `tapaworker.resource.yaml`. |
| `--verbose` | More detail, including stack traces and test output |
| `--no-color` | Disable colours (also honours `NO_COLOR`) |
| `-v, --version` | Print the CLI version |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Validation, test or build failure (including `NOT READY`) |
| `2` | Feature not available yet (registry commands) |
| `64` | Bad usage: unknown option or missing argument |

## Environment variables

| Variable | Used for |
|---|---|
| `TAPAWORKER_PYTHON` | Python interpreter for Python resources. Default: the project's `.venv`, then `venv`, then `python3`. |
| `TAPAWORKER_LIVE=1` | Run tests marked `tapaworker_live` (pytest), which make real HTTP requests to `network.allow` hosts |
| `TAPAWORKER_CREDENTIALS_PASSPHRASE` | Encrypts the token file when no OS keychain is available |
| `NO_COLOR` | Disable colours |

---

## Build and test

### `tapaworker create [dir]`

Create a project from a template. Without options it asks interactively.

| Option | Meaning |
|---|---|
| `-l, --language <typescript\|python>` | Language |
| `-t, --type <type>` | `tool`, `integration`, `skill`, `workflow`, `data_connector` or `knowledge_processor` (picks a default template) |
| `--template <id>` | Template id; `--list` shows them all |
| `-n, --name <name>` | Human-readable name; the id is derived from it |
| `--id <id>` | Resource id (kebab-case) |
| `-d, --dir <dir>` | Target directory (same as `[dir]`) |
| `--author <name>` | Author (default: `git config user.name`) |
| `--install` | Python: create `.venv` and install the SDK, dependencies and pytest |
| `-f, --force` | Write into a non-empty directory |
| `--list` | List templates |

```bash
tapaworker create --name "Weather forecast" --template http-api-tool
tapaworker create --language python --type integration --name "CRM sync" --dir crm-sync --install
```

### `tapaworker validate [manifest]`

Validate `tapaworker.resource.yaml`: the JSON Schema, the semantic rules (SPEC §2.8) and every referenced file (schemas, entry, README, instructions). Errors and warnings show line numbers and a suggested fix.

| Option | Meaning |
|---|---|
| `--strict` | Treat warnings as errors |
| `--no-files` | Manifest-only mode: do not check referenced files |

### `tapaworker inspect`

Show the resolved manifest: actions, permissions, network and configuration. Use `--resolved` (or the global `--json`) to print the full resolved JSON, with defaults applied and schemas inlined.

### `tapaworker docs`

Generate Markdown documentation of the actions from the manifest. Options: `-o, --output <file>` (default `docs/ACTIONS.md`) and `--stdout`.

### `tapaworker dev`

Watch the project, re-validate on every change, and invoke actions from an interactive prompt (`<action> {json}`) or from the web playground.

| Option | Meaning |
|---|---|
| `-p, --port <port>` | Playground port (default `4799`) |
| `--host <host>` | Interface to bind (default `127.0.0.1`; keep it local, because secrets from `.env` are used) |
| `--no-playground` / `--no-prompt` | Turn either off |
| `--open` | Open the playground in a browser |

Local configuration comes from `config.yaml` (non-secret) and `.env` (secrets) in the project root, falling back to environment variables with the same names.

### `tapaworker test`

Run the standard test suite and write the report (`tapaworker.test-report/1`, see [`spec/artifact.md`](../spec/artifact.md)):

1. **Manifest Validation**: schema and semantic rules
2. **Action Registration**: the code registers exactly the manifest's actions, and the generic conformance fixtures pass
3. **Input Validation**: invalid inputs are rejected with `INVALID_INPUT`
4. **Output Validation**: the examples' outputs match `output_schema`
5. **Permission Validation**: actions without their permissions get `PERMISSION_DENIED`
6. **Security Checks**: [`@tapaworker/security`](security.md)
7. **Execution Tests**: action examples, plus your own tests (`node --test` on `tests/*.test.ts`, or pytest)

| Option | Meaning |
|---|---|
| `--action <id>` | Only this action (and unit tests whose names match it) |
| `--offline` | Skip dependency audits that need the network. They are reported as skipped. |
| `--skip-unit` | Do not run the project's own tests |
| `--report <file>` | Report path (default `.tapaworker/test-results.json`) |

The result is `READY FOR REVIEW` when nothing failed, otherwise `NOT READY` with exit code 1.

### `tapaworker build`

Build the code bundle and artifact contents into `.tapaworker/build/artifact`. TypeScript: one ESM bundle (`code/index.mjs`) built by esbuild for `runtime.version`. Python: the source tree plus dependencies vendored for AWS Lambda.

| Option | Meaning |
|---|---|
| `--host-platform` | Python: install dependencies for this machine instead of Lambda (`manylinux2014`) |
| `--arch <x86_64\|arm64>` | Python: Lambda architecture for vendored wheels (default `x86_64`) |

### `tapaworker package`

Test, build and write `dist/<id>-<version>.tapaworker.tgz`. See [Packaging](packaging.md).

| Option | Meaning |
|---|---|
| `--skip-tests` | Do not run tests (the report then says `NOT_READY`) |
| `--allow-not-ready` | Write the artifact even if tests fail (the registry will refuse it) |
| `--offline` | Skip dependency audits that need the network |
| `--out-dir <dir>` | Output directory (default `<project>/dist`) |
| `--host-platform`, `--arch` | As for `build` |

---

## Registry and account

These commands store credentials and settings today. Everything that talks to the registry exits with code **2** and prints "The TapAworker registry is not available yet". Nothing is sent anywhere. See [What's coming](whats-coming.md).

| Command | Today |
|---|---|
| `tapaworker configure [--profile <name>] [--base-url <url>] [--use] [--list]` | Manage profiles and the registry base URL |
| `tapaworker login [--token [token]] [--token-stdin] [--profile <name>]` | Store a token in the OS keychain (or an encrypted file). In CI: `echo "$TOKEN" \| tapaworker login --token-stdin`. |
| `tapaworker logout [--profile <name>]` | Remove the stored token |
| `tapaworker whoami [--profile <name>]` | Show the profile and whether a token is stored |
| `tapaworker publish [artifact] [--channel <channel>]` | Not available yet (exit 2) |
| `tapaworker search <query> [--type <type>]` | Not available yet |
| `tapaworker info <resource>` | Not available yet |
| `tapaworker versions <resource>` | Not available yet |
| `tapaworker deploy <resource@version> --workspace <id> [--department <id>]` | Not available yet |
| `tapaworker deployment-status <deployment>` | Not available yet |
| `tapaworker rollback <resource> --to <version> --workspace <id>` | Not available yet |

With `--json`, an unavailable command prints `{"ok": false, "error": {"code": "registry_unavailable", ...}}`. The [GitHub Action](../actions/resource-action/README.md) uses this to report "registry not available yet" without failing your build.

---

## Related tools

| Tool | Purpose |
|---|---|
| `tapaworker-security [path]` (`@tapaworker/security`) | The security checker on its own: `--json`, `--strict`, `--offline`. Also scans `.tapaworker.tgz` artifacts. See [Security](security.md). |
| `tapaworker-runner --project <dir>` (`@tapaworker/resource-sdk`) | The TypeScript local runner (one JSON request on stdin, one response on stdout) |
| `python -m tapaworker.runner --project <dir>` | The Python local runner |
| `python -m tapaworker validate \| describe \| docs \| schemas \| invoke` | Python SDK helpers; `schemas --write` regenerates schema files from Pydantic models |
| `python -m tapaworker_testing report --run-tests [--json <file>]` | The review report from the Python harness |
