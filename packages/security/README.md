# @tapaworker/security

Security checks for TapAworker resources, in TypeScript or Python. The scanner looks at a resource project, or at a packaged `dist/<id>-<version>.tapaworker.tgz`, and reports findings at three severities:

| Severity | Meaning |
|---|---|
| `block` | Must be fixed. `tapaworker test` and `tapaworker package` fail. |
| `warn` | Probably wrong, or risky enough that a reviewer will ask about it. |
| `info` | Worth knowing; no action needed. |

`tapaworker test` runs it for you. You can also run it on its own:

```bash
npx @tapaworker/security .                 # human summary, exit 1 on any block finding
npx @tapaworker/security . --json          # JSON report on stdout
npx @tapaworker/security dist/my-tool-1.0.0.tapaworker.tgz
npx @tapaworker/security . --strict        # CI: also fail when a check could not run
```

Exit codes: `0` no block findings, `1` block findings (or, with `--strict`, an incomplete scan), `2` usage or runtime error. Run `tapaworker-security --help` for every option.

## What it checks

### Secrets (`secrets`)

High-confidence provider formats are `block`: AWS access keys and secret keys, OpenAI, Anthropic, GitHub, Slack tokens and webhooks, Stripe live keys, Razorpay key secrets, Google API keys, and PEM private keys. Stripe test keys and Razorpay live key ids are `warn`. A credential-like name (`api_key`, `token`, `password`, `client_secret`, ...) assigned a high-entropy literal is a `warn` (`secret.generic-high-entropy`). Placeholders (`your-key`, `<...>`, `${...}`, `example`, `test`) are ignored.

Every file in the project is scanned, including tests, except `node_modules`, `dist`, virtualenvs and caches. Values never appear in the report: snippets keep the first four characters.

`.env` is where the local tools read secrets (see the spec, section 2.5), so its values are not findings in a project. A `.env` that is **not** git-ignored is `block`, and so is any `.env` inside an artifact.

### Dependencies (`dependencies`)

- TypeScript: `npm audit --json --package-lock-only --omit=dev` on the project's `package-lock.json`. `critical`/`high` are `block`, `moderate` is `warn`, `low` is `info`.
- Python: `pip-audit` on `requirements.txt` (or the project's `pyproject.toml`). pip-audit reports no severity, so a vulnerability with a published fix is `block` (upgrade) and one without a fix is `warn`.

If the tool is missing, there is no lockfile, or the audit fails (it needs network access), the check is recorded as `skipped` or `error` with the reason. The scanner never reports it as passed. `--strict` turns an incomplete scan into a failure. Install pip-audit with `pip install pip-audit`.

### Static analysis (`static`)

Static analysis runs on source files only. Tests (`test/`, `tests/`, `*.test.ts`, `test_*.py`, `conftest.py`) are skipped because they never run on the platform. Comments and string literals are ignored.

| Rule | Severity | TypeScript / JavaScript | Python |
|---|---|---|---|
| `*.eval` / `py.eval-exec` | block | `eval()` | `eval()`, `exec()` |
| `ts.new-function`, `ts.string-timer` | block | `new Function()`, `setTimeout("code")` | |
| `ts.child-process` / `py.subprocess` / `py.os-system` | block | `child_process`, `vm`, `worker_threads`, `cluster` | `subprocess`, `pty`, `os.system`, `os.popen`, `os.exec*`, `os.spawn*` |
| `py.unsafe-deserialization` | block / warn | | `pickle.loads`, `marshal`, `dill`, `yaml.unsafe_load` (block); `yaml.load` without `SafeLoader` (warn) |
| `*.raw-network` | block | global `fetch()`, `http`, `https`, `net`, `axios`, `node-fetch`, `undici`, `ws`, ... | `requests`, `httpx`, `urllib.request`, `urllib3`, `http.client`, `aiohttp`, `socket`, ... |
| `*.fs-write-outside-tmp` | block (literal path) / warn | `writeFile`, `mkdir`, `rm`, ... not under `os.tmpdir()` | `open(..., "w")`, `os.remove`, `shutil.*`, `Path.write_text`, ... not under `tempfile` |
| `*.env-undeclared` | warn | `process.env.X` where X is not a declared configuration key | `os.environ["X"]`, `os.getenv("X")` |
| `*.env-dump` | block | `JSON.stringify(process.env)`, `{...process.env}` | `dict(os.environ)`, `os.environ.copy()` |
| `ts.dynamic-require`, `ts.dynamic-import`, `py.dynamic-code` | warn | `require(variable)`, `import(variable)` | `compile()`, `__import__()` |

Outbound HTTP must go through `ctx.fetch`, which enforces `network.allow` and the `internet.*` permissions in local tests as well as on the platform.

### Manifest risk review (`manifest`)

| Rule | Severity |
|---|---|
| `manifest.missing`, `manifest.unparseable` | block |
| `manifest.unknown-permission`: not in `spec/permissions.yaml` | block |
| `manifest.high-risk-permission` | info |
| `manifest.unused-permission`: requested but no action declares it | warn |
| `manifest.network-wildcard-all`, `manifest.network-invalid-entry` (scheme, port, path) | block |
| `manifest.network-internal-host`: localhost, `*.internal`, `169.254.*`, IP literals | block |
| `manifest.network-wildcard-shared`: `*.github.io`, `*.amazonaws.com`, `*.co.uk`, ... | block |
| `manifest.network-wildcard`: other `*.domain` wildcards | warn with `internet.write`, else info |
| `manifest.internet-without-allowlist` | block |
| `manifest.allowlist-without-permission` | warn |
| `manifest.approval-missing`: a write/external action whose risk, or whose permissions' risk, is high, without `requires_approval: true` | block |
| `manifest.approval-recommended`: an external action without approval | warn |
| `manifest.risk-understated`, `manifest.side-effects-understated` | warn |
| `manifest.secret-not-marked`: a credential-like configuration key without `secret: true` | block |
| `manifest.auth-without-secret`, `manifest.oauth-broad-scope` | warn |
| `manifest.config-undeclared`: code reads `ctx.config` / `ctx.secrets` keys that are not declared | block |
| `manifest.secret-read-as-config`: a secret read through `ctx.config` | warn |
| `manifest.fetch-host-not-allowed`: `ctx.fetch("https://host/...")` with a host outside `network.allow` | warn |
| `manifest.fetch-without-permission` | warn |

### Artifact integrity (`artifact`, artifacts only)

The archive is read in memory and never extracted. These are `block`: absolute or `..` paths, symlinks and device files, checksum mismatches, files missing from or not listed in `checksums.sha256`, and an `artifact.content_digest` that does not match. Unexpected root files and a `signature.json` (reserved for the platform) are `warn`. TypeScript artifacts hold a bundle (`code/index.mjs`) and Python artifacts may hold `code/vendor/`. Both are scanned for secrets, but static rules are not run on them because they would report the SDK and your dependencies. Static rules run on the project sources, which `tapaworker test` checks before packaging.

## Allowlist

A false positive can be suppressed in `.tapaworker-security.yaml` at the project root. Every entry needs a `reason`:

```yaml
allow:
  - fingerprint: 3f9a1c0d7e2b4a61       # one exact finding (the report prints fingerprints)
    reason: Public demo key published in the provider's docs
  - rule: secret.generic-high-entropy   # a rule (or prefix: "secret.*") ...
    path: "tests/fixtures/**"           # ... optionally limited to a path glob
    reason: Fake credentials used by tests
```

Or suppress one finding inline, on the same line or the line above:

```ts
// tapaworker-security: ignore ts.eval -- evaluates a sandboxed arithmetic grammar, see docs/eval.md
```

```python
# tapaworker-security: ignore py.fs-write-outside-tmp -- path comes from tempfile.mkdtemp() above
```

Suppressed findings stay in the report under `suppressed`, with their reason. Platform review re-runs the scanner and sees every suppression.

## API

```ts
import { scan, scanProject, scanArtifact, formatReport } from "@tapaworker/security";

const report = await scanProject("./my-resource", { strict: false });
console.log(formatReport(report, { color: true }));
if (!report.summary.passed) process.exitCode = 1;
```

`ScanOptions`: `checks` (subset of `secrets`, `static`, `manifest`, `dependencies`), `language`, `strict`, `offline`, `allowlistFile`, and `exec` (to replace how `npm`/`pip-audit` are run, for tests).

### Report format (`tapaworker.security-report/1`)

```json
{
  "schema": "tapaworker.security-report/1",
  "tool": { "name": "@tapaworker/security", "version": "0.1.0" },
  "generatedAt": "2026-12-01T10:00:00.000Z",
  "target": { "kind": "project", "path": "/work/my-tool", "language": "typescript", "resourceId": "my-tool", "resourceVersion": "1.0.0" },
  "summary": { "passed": false, "complete": true, "block": 1, "warn": 0, "info": 0, "suppressed": 0, "filesScanned": 12 },
  "checks": [
    { "id": "secrets", "status": "ran", "note": "12 files" },
    { "id": "dependencies", "status": "skipped", "tool": "pip-audit", "note": "skipped: pip-audit is not installed ..." }
  ],
  "findings": [
    { "rule": "ts.eval", "check": "static", "severity": "block", "message": "Calls eval()", "remediation": "...",
      "file": "src/index.ts", "line": 12, "column": 3, "snippet": "eval(input.code);", "fingerprint": "3f9a1c0d7e2b4a61" }
  ],
  "suppressed": []
}
```

`passed` is `false` when any `block` finding remains. With `strict`, it is also `false` when a check was skipped or failed. `complete` tells you whether every requested check ran.

## Limits

The analysis is lexical (no type information). Code that hides what it does, for example `globalThis["ev" + "al"]`, can get past it. That is why the platform also runs resources on AWS Lambda with an egress allowlist, without secrets in the environment, and with human review for high-risk permissions. Treat a clean report as necessary, not sufficient.

## Updating the permission vocabulary

`src/vocabulary.generated.ts` is generated from `spec/permissions.yaml`:

```bash
npm run sync-spec -w @tapaworker/security
```

A unit test fails if the two drift apart.
