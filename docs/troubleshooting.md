# Troubleshooting

Find the error you see, then the fix. Run any command with `--verbose` for stack traces and full test output.

## Install and setup

| Symptom | Cause and fix |
|---|---|
| `npm error notarget No matching version found for @tapaworker/cli@^0.1.0` | Your project was made with CLI 0.4.0, whose TypeScript starters asked for a version that does not exist. In `package.json`, set `@tapaworker/cli` to `^0.4.1` and run `npm install` again. New projects: `npm install --global @tapaworker/cli@latest`. |
| `No matching distribution found for tapaworker-resource-sdk` (or `tapaworker-testing`) | The Python packages are not on PyPI yet. Build them once and set `PIP_FIND_LINKS`: [Python packages](quickstart.md#python-packages). |
| `tapaworker-testing is not installed for /some/other/python` | Another virtual environment is active in your shell, and the CLI uses it. Run `deactivate`, or activate the project's `.venv`. |
| `ModuleNotFoundError: No module named 'tapaworker'` when the CLI runs a Python resource | The CLI uses the active virtual environment, then `.venv/bin/python` in the project, then `venv/`, then `python3`. Create `.venv` and install the SDK there, or set `TAPAWORKER_PYTHON=/path/to/python`. |
| `No module named pip` during `tapaworker build` / `package` (Python) | Vendoring needs pip in that interpreter. Use `python -m venv .venv` (which includes pip), or run `python -m ensurepip`. |
| `TypeScript entries need a build` | The TypeScript runner needs the bundle the CLI makes. Run through `tapaworker dev` / `test`, not by starting the runner by hand. |

## Validation

| Error code | Fix |
|---|---|
| `schema_violation` | The message names the field and line. Unknown top-level keys are errors, unless they start with `x-`. |
| `unknown_permission` | Use a name from [`spec/permissions.yaml`](../spec/permissions.yaml). |
| `permissions_mismatch` | The top-level `permissions` must be exactly the union of the actions' `permissions`. |
| `network_allow_required` | An `internet.*` permission needs at least one host in `network.allow`. |
| `acting_tests_missing` | An action that acts outside the company needs 2 evals: one where the Worker should use it (`expect: {calls: <action id>}`) and one where it should not (`expect: {does_not_call: [<action id>]}`). Tests never really act. |
| `effect_mismatch` | `effect: sends`, `books` or `spends` needs `side_effects: external`; `writes` or `deletes` needs `write` or `external`. |
| `unknown_action` | An eval names an action id this resource does not have. Check the spelling. |
| `list_invalid` | A role's list has a problem the message names: the first field must be `type: text`, keys and labels must differ, and only a `choice` field has `options`. |
| `outcome_invalid` | An outcome has a problem the message names: a repeated name or count, a `list` or `stage` without `counts: stage`, or a list or stage your role doesn't have. |
| `list_protected_field` | A list about job applicants can't have a field for age, gender, religion, caste, marital status or similar. Remove the field. |
| `side_effects_understated` | For example, `internet.write` implies `side_effects: external`. Raise the action's `side_effects`. |
| `approval_required` | An action with `risk: high` must set `requires_approval: true`. |
| `auth_secret_missing` | `auth.type: api_key` or `basic` needs a required configuration entry with `secret: true`. |
| `file_not_found` | A schema path, `runtime.entry`, `docs.readme` or `instructions` file is missing. Paths are relative to the project root; a Worker's bundled skills are in `docs/`. |
| `unsupported_schema_version` | Use a version from `"1.0"` to `"1.12"`, as a string in quotes (`1.10` without quotes is the number 1.1). |
| `schema_version_too_low` | You use something newer than your `schema_version`: `background` needs `"1.2"`, `results` `"1.3"`, `evals` `"1.4"`, the types `policy`, `role`, `voice` and `worker` `"1.5"` to `"1.8"`, `effect` or evals with `calls` / `does_not_call` `"1.9"`, a role's `lists` `"1.10"`, `connects_to` `"1.11"`, and a role's `helpers`, `outcomes` or `channels` `"1.12"`. |
| `connects_to_invalid` | `connects_to` belongs on a tool or integration with code, and `network.allow` must name the system's web addresses. |
| `evals_missing` (warning) | A skill, policy, role or Worker without code needs at least 3 [quality tests](content.md#quality-tests-evals) to be published. |

## Invocation errors (in `dev`, tests or the report)

| Code | Typical cause |
|---|---|
| `PERMISSION_DENIED` | One of: the action did not declare the permission; the test passed `permissions` without it; `ctx.fetch` went to a host not in `network.allow`; the URL was `http://` (allowed only for `localhost` with `env: local`); the method needs `internet.write`; the URL had `user:pass@`; or a **redirect** led to a host that is not allowed. Add the final host to `network.allow` too. |
| `CONFIG_MISSING` | A required key is missing or empty. Locally: add it to `config.yaml` (non-secret) or `.env` (secret). In tests: pass `config` / `secrets`. |
| `INVALID_INPUT` | The input failed `input_schema`; `details.errors` lists `{path, message}`. Or your code raised it on purpose. |
| `INVALID_OUTPUT` | Your handler returned something that does not match `output_schema`. This is always a resource bug. Compare the output with the schema in the message. |
| `TIMEOUT` | The handler ran past `timeout_seconds` (action) or `execution.timeout_seconds`. Pass `ctx.signal` to slow calls, and use `ctx.remainingMs()` / `ctx.remaining_seconds()` to stop early. |
| `INTERNAL` | An unhandled exception. Run `tapaworker dev --verbose` to see the stack trace locally. In production the message is redacted. |
| `UPSTREAM_ERROR` / `UNAUTHORIZED` / `RATE_LIMITED` | Mapped from the upstream HTTP status by `ctx.fetch`. Check your credentials and the provider's status. |

## When it fails for a customer

Open **Logs** in [Forge](https://forge.tapaworker.in/logs). It lists every call of your code resources in the last 30 days: when, which action and version, how long it took, and the error code with its likely cause.

- **You don't see** which workspace it was, which Worker called it, or what went in and came out. That belongs to the customer.
- **You do see** which platform services and resources your code called, and which of those failed.
- To find the cause, open the call and choose **Run it in the test area**. There you run the same action with your own input and see what your code wrote with `ctx.logger`.
- Your own runs in the test area aren't in the logs.

## Tests

| Symptom | Fix |
|---|---|
| `Result: NOT READY` | The failing section lists each failed check. Fix those first; warnings do not block. |
| `Execution Tests ✗ unit tests N failing` | Re-run with `--verbose` to see the test output. TypeScript tests run with `node --test`: use `node:test` and `node:assert`, not Jest or Vitest APIs. |
| `example "..." returns the expected output ... got ...` | The manifest's `examples[].output` disagrees with what the code returns, for an action with `side_effects: none`. Fix whichever one is wrong. |
| `UnexpectedRequest` / an unmatched fake-fetch route | The code called a URL you did not register. Register the exact URL, a `*` prefix or a RegExp. |
| A live test is skipped | Live tests run only with `TAPAWORKER_LIVE=1`. |

## Security checks

| Finding | Fix |
|---|---|
| `ts.raw-network` / `py.raw-network` | Replace `fetch`, `axios`, `requests` or `httpx.get` with `ctx.fetch`. Importing `httpx` only for types is allowed. |
| `manifest.config-undeclared` | The code reads `ctx.config` or `ctx.secrets` with a key the manifest does not declare. Declare it. |
| `secret.*` in a test file | Build fake credentials at runtime, or use obvious placeholders such as `test-key`. Real-looking tokens get blocked by GitHub push protection too. |
| `secret.dotenv-not-ignored` | Add `.env` to `.gitignore`. |
| `dependencies: SKIPPED` / `ERROR` | `npm audit` needs `package-lock.json` and network access; `pip-audit` must be installed and able to resolve `requirements.txt`. The report never counts a skipped audit as passed. CI uses `--strict` to make it fail. |
| A false positive | Allowlist it with a reason. See [Security](security.md#false-positives). |

## Packaging

| Symptom | Fix |
|---|---|
| `package` stops after tests | It refuses to package a `NOT READY` resource. Fix the tests. `--allow-not-ready` exists only for local inspection. |
| Python wheels fail to install for Lambda | A dependency has no `manylinux2014` wheel for the target architecture. Pin a version that has one, try `--arch arm64`, or replace the dependency. |
| `artifact.checksum-mismatch` when checking an artifact | The archive was edited after packaging. Rebuild it; never edit artifacts by hand. |

## Still stuck?

Open an issue with the command, the full output from `--verbose`, your OS, and your Node and Python versions. Remove any secrets first. For security problems, follow [SECURITY.md](../SECURITY.md) instead.
