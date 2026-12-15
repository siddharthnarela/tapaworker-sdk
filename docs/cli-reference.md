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
| `2` | Not available: `deploy`, `deployment-status`, `rollback` (deployment is done by TapAworker) |
| `64` | Bad usage: unknown option or missing argument |

## Output

In a terminal, commands show a header with the CLI version, one line per step with a spinner while it runs and its
time when it ends, a ✓ or ✗ summary, and a **Next** box with the commands that usually come next. Errors start with
✗ and, when there is one, a `fix:` line that says what to do.

When the output is not a terminal (a pipe, a file, or `CI` is set) there are no spinners and no boxes: the same summary
lines and a plain `Next:` list. `--json` prints JSON only on stdout, with progress on stderr. Its shape and the exit
codes do not depend on any of this. `--verbose` adds each step as a line on stderr in plain mode.

`tapaworker --help` lists the commands in four groups: Start, Build, Publish and Account.

## Environment variables

| Variable | Used for |
|---|---|
| `TAPAWORKER_PYTHON` | Python interpreter for Python resources. Default: the virtual environment that is active in your shell, then the project's `.venv`, then `venv`, then `python3`. |
| `PIP_FIND_LINKS` | pip's own setting: the folder with the TapAworker wheels, until the [Python packages](quickstart.md#python-packages) are on PyPI |
| `TAPAWORKER_LIVE=1` | Run tests marked `tapaworker_live` (pytest), which make real HTTP requests to `network.allow` hosts |
| `TAPAWORKER_CREDENTIALS_PASSPHRASE` | Encrypts the token file when no OS keychain is available |
| `NO_COLOR` | Disable colours |

---

## Build and test

### `tapaworker create [dir]`

Create a project from a template. In a terminal, without `--name` or `--id`, it asks: what you are building (tool,
integration, skill, workflow, data connector or knowledge processor), which template to start from, the language, the
name, the id, the folder, and whether to install dependencies now. Options you pass are not asked again.

| Option | Meaning |
|---|---|
| `-l, --language <typescript\|python>` | Language |
| `-t, --type <type>` | `tool`, `integration`, `skill`, `workflow`, `data_connector` or `knowledge_processor` (picks a default template). For a policy, role, voice, Worker or skill without code, copy a manifest from [this page](content.md). |
| `--template <id>` | Template id; `--list` shows them all |
| `-n, --name <name>` | Human-readable name; the id is derived from it |
| `--id <id>` | Resource id (kebab-case) |
| `-d, --dir <dir>` | Target directory (same as `[dir]`) |
| `--author <name>` | Author (default: `git config user.name`) |
| `--install` | Install dependencies now. TypeScript: `npm install`. Python: create `.venv` and install the SDK, dependencies and pytest ([Python packages](quickstart.md#python-packages)) |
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

These commands talk to the TapAworker registry ([Publishing](publishing.md); API: [`spec/registry-api.yaml`](../spec/registry-api.yaml)). Every command that needs the registry takes `--profile <name>`; the built-in profiles are `default` (`https://api.tapaworker.in/registry`) and `staging` (`https://staging-api.tapaworker.in/registry`). Tokens are never printed.

| Command | What it does |
|---|---|
| `tapaworker configure [--profile <name>] [--base-url <url>] [--use] [--list]` | Manage profiles and the registry base URL. A 0.1.x default (`https://api.tapaworker.in`) is migrated to `…/registry` automatically. |
| `tapaworker login [--token [token]] [--token-stdin] [--profile <name>] [--no-verify]` | Check a developer token (`twp_…`) with the registry (`whoami`), then store it in the OS keychain (or an encrypted file). In CI: `echo "$TOKEN" \| tapaworker login --token-stdin`, or set `TAPAWORKER_TOKEN`. |
| `tapaworker logout [--profile <name>]` | Remove the stored token |
| `tapaworker whoami [--offline]` | Your developer account, token id, scopes, expiry and uploads left today. `--offline` only shows whether a token is stored. |
| `tapaworker publish [artifact] [--request <id>] [--notes <text>] [--wait] [--timeout <min>] [--skip-local-checks] [--channel staging\|production]` | Local checks, upload (checksum-verified, straight to storage), submit, and with `--wait` follow validation. Default artifact: the project's `dist/<id>-<version>.tapaworker.tgz`. `--channel` picks the staging or production registry when `--profile` is not given. Exit 1 when local checks or validation fail. |
| `tapaworker status <sub_…\|id@version> [--wait]` | A submission's state, failed checks and reviewer notes |
| `tapaworker versions <id>` | Versions and their states (all of yours; published, deprecated and yanked ones of others) |
| `tapaworker info <id>[@version]` | A resource's details: permissions, network hosts, actions |
| `tapaworker search <query> [--limit <n>]` | Search published resources |
| `tapaworker deprecate <id@version> [--replacement <version>] [--message <text>]` | Deprecate one of your published versions; installs keep working |
| `tapaworker yank <id@version> --reason <text> [--yes]` | Withdraw one of your versions everywhere, irreversibly. `--yes` is required without a terminal. |
| `tapaworker requests list [--mine]` · `requests show <id>` · `requests claim <id>` · `requests release <id>` | Missing-resource requests from TapAworker: browse, read the spec, claim for 14 days, give back |
| `tapaworker deploy` · `deployment-status` · `rollback` | Exit 2: deployment is not a developer command. Published resources reach workspaces through TapAworker, and each workspace Owner approves them. |

Registry errors print the registry's error code and a hint; with `--json`, `{"ok": false, "error": {"code", "message", "hint"}}`. Environment: `TAPAWORKER_TOKEN` (token, overrides the stored one), `TAPAWORKER_PROFILE`, `TAPAWORKER_BASE_URL`, `TAPAWORKER_CONFIG_DIR`, `TAPAWORKER_KEYRING=file` (skip the OS keychain), `TAPAWORKER_CREDENTIALS_PASSPHRASE`.

---

## Related tools

| Tool | Purpose |
|---|---|
| `tapaworker-security [path]` (`@tapaworker/security`) | The security checker on its own: `--json`, `--strict`, `--offline`. Also scans `.tapaworker.tgz` artifacts. See [Security](security.md). |
| `tapaworker-runner --project <dir>` (`@tapaworker/resource-sdk`) | The TypeScript local runner (one JSON request on stdin, one response on stdout) |
| `python -m tapaworker.runner --project <dir>` | The Python local runner |
| `python -m tapaworker validate \| describe \| docs \| schemas \| invoke` | Python SDK helpers; `schemas --write` regenerates schema files from Pydantic models |
| `python -m tapaworker_testing report --run-tests [--json <file>]` | The review report from the Python harness |
