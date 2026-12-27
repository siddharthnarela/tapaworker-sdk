# TapAworker security check

**Find passwords, risky code and unsafe settings in a TapAworker resource before you publish it.**

Businesses let your code work with their data, so [TapAworker](https://tapaworker.in) checks every version. This package is that check. Run it yourself and you know the result before you publish.

> `tapaworker test` from the [TapAworker CLI](https://www.npmjs.com/package/@tapaworker/cli) already runs it. Use this package when you want only the security part, or want it in your own scripts.

## Use it

In your project folder:

```bash
npx @tapaworker/security .
```

It works for TypeScript and Python. Every finding says what is wrong, where, and what to do:

| Level | Meaning |
|---|---|
| `block` | Fix it. You can't publish with it |
| `warn` | Probably wrong, or a reviewer will ask about it |
| `info` | Good to know |

## The findings you'll meet most

| Finding | What to do |
|---|---|
| A key or password in the code | Remove it, and make a new one at the provider, because the old one is out. Put it in `.env` while you build, and read it with `ctx.secrets` |
| `.env` is not ignored by git | Add `.env` to `.gitignore` |
| Your code calls `fetch`, `axios` or `requests` | Use `ctx.fetch` |
| `eval`, or starting other programs | Not possible on TapAworker. Find another way |
| Internet permission without addresses | List them in `network.allow` |
| A package with a known problem | Update it: `npm audit fix`, or a newer version in `requirements.txt` |

## Other ways to run it

```bash
npx @tapaworker/security . --json          # JSON, for scripts
npx @tapaworker/security . --strict        # for CI: also fail when a check could not run
npx @tapaworker/security dist/my-tool-1.0.0.tapaworker.tgz    # a packed resource
```

Exit codes: `0` nothing to block, `1` something to fix, `2` it could not run. `--help` shows every option.

The rest of this page is the full reference.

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
  "tool": { "name": "@tapaworker/security", "version": "0.9.0" },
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

## More

[Security guide](https://forge.tapaworker.in/docs/security) · [Report a security problem](https://github.com/siddharthnarela/tapaworker-sdk/blob/main/SECURITY.md) · [Issues](https://github.com/siddharthnarela/tapaworker-sdk/issues) · License: Apache-2.0
