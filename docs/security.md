# Security

TapAworker runs resource code it did not write, for businesses that trust it with their customers' data. The platform therefore treats every resource as **untrusted**, and defends in layers:

1. **Your manifest declares everything**: permissions, hosts, configuration and secrets, side effects and risk.
2. **The SDKs enforce it locally.** `ctx.fetch` refuses hosts outside `network.allow`, plain `http`, and methods your `internet.*` permission does not allow. Missing permissions and configuration fail before your code runs. Secrets are redacted from logs, errors and output.
3. **The security checker** (`@tapaworker/security`) catches what the SDK cannot see at runtime: hard-coded secrets, vulnerable dependencies, dangerous APIs, and risky manifests.
4. **The platform** re-runs these checks during validation, sends risky resources to human review, and runs code on AWS Lambda with an egress allowlist and KMS-encrypted secrets that are resolved per invocation.

## Running the checks

`tapaworker test` runs the security checker as part of the test report (section "Security Checks"). Any `block` finding fails the run, and `tapaworker package` refuses to build. You can also run it on its own:

```bash
npx @tapaworker/security .                    # summary; exit 1 on block findings
npx @tapaworker/security . --json --out security-report.json
npx @tapaworker/security dist/my-tool-1.0.0.tapaworker.tgz   # check a built artifact
npx @tapaworker/security . --strict           # CI: also fail if a check could not run
```

Severity levels:

| Level | Effect |
|---|---|
| **block** | Fails `tapaworker test` and `tapaworker package`. Fix it. |
| **warn** | Shown in the report. Reviewers will ask about it. |
| **info** | Context only. |

## What gets blocked, and what to do instead

| You wrote | Why it is blocked | Do this |
|---|---|---|
| `const key = "sk_live_..."` | Hard-coded credential | Declare `{key: stripe_key, secret: true}` and call `ctx.secrets.require("stripe_key")` |
| `fetch(url)`, `axios`, `requests.get`, `httpx`, `socket` | Bypasses the allowlist and the call log | `ctx.fetch(url)` in TypeScript, `await ctx.fetch(url)` in Python |
| `eval`, `new Function`, `exec`, `pickle.loads` | Runs attacker-controlled code | Parse data (`JSON.parse`, `json.loads`, `ast.literal_eval`) |
| `child_process`, `subprocess`, `os.system` | No shell in the sandbox; a common escape route | Do it in-process or call an API |
| `writeFileSync("/data/x")`, `open("/var/x", "w")` | The runtime file system is read-only outside the temp directory | `os.tmpdir()` / `tempfile` for scratch files |
| `JSON.stringify(process.env)`, `dict(os.environ)` | Can leak platform credentials | Read declared configuration only |
| `network.allow: ["*.github.io"]` | Anyone can host a subdomain there | List your exact host |
| `email.send` action without `requires_approval: true` | High-risk external effect without a human in the loop | Set `requires_approval: true` |
| `{key: api_token}` without `secret: true` | The value would be stored and shown in plain text | Add `secret: true` |
| `ctx.config.get("region")` with no `region` in the manifest | It will never be supplied | Declare it under `configuration` |

The full rule list, with ids and severities, is in the [package README](../packages/security/README.md).

## Dependencies

The checker runs `npm audit` (TypeScript) or `pip-audit` (Python). Commit your lockfile (`package-lock.json`) or pin `requirements.txt`, so that what you test is what gets audited and bundled. If the audit tool is missing or offline, the report says **skipped**, never "passed". Install pip-audit with `pip install pip-audit`. Use `--strict` in CI so that a skipped audit fails the build.

Keep dependencies few. TypeScript resources are bundled into a single file and Python dependencies are vendored into the artifact, so every dependency ships with your resource and is reviewed with it.

## False positives

If a finding is wrong, suppress it with a reason, either in `.tapaworker-security.yaml`:

```yaml
allow:
  - fingerprint: 3f9a1c0d7e2b4a61
    reason: Public sandbox key from the provider's docs; it cannot reach real data
```

or inline:

```ts
// tapaworker-security: ignore ts.fs-write-outside-tmp -- path is built from os.tmpdir() in makeScratch()
```

Suppressions stay in the report with their reasons. The platform's validation re-runs the checker and shows every suppression to reviewers, so explain them as you would to a reviewer.

## Secrets during development

- Put local secrets in `.env` at the project root and keep `.env` git-ignored. The checker blocks a `.env` that is not ignored, or one that ended up inside an artifact.
- Commit `.env.example` with placeholder values only.
- If a secret was ever committed, rotate it with the provider. Removing it from git history is not enough.

## Reporting a vulnerability

To report a vulnerability in the SDKs, the CLI or this checker, see [SECURITY.md](../SECURITY.md). Do not open a public issue.
