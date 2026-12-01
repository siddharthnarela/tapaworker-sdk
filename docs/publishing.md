# Publishing to the TapAworker registry

The registry takes a packaged resource (`dist/<id>-<version>.tapaworker.tgz`), re-runs every check in a sandbox,
deploys it as an isolated function, runs the platform conformance suite against that function, and queues it for a
TapAworker reviewer. Once approved and published, workspaces can install it.

## Before you start

- **A developer token.** The registry is invite-only. TapAworker staff invite you and create a token (`twp_…`)
  with the scopes you need: `registry:read`, `registry:publish`, `registry:yank`, `requests:claim`. It is shown
  once and expires after 90 days by default.
- **CLI 0.2.0 or later**: `npm install --global @tapaworker/cli@latest`.
- **What this release accepts.** Code resources on **Python 3.12** or **Node.js 22**, using only the
  `internet.read` / `internet.write` permissions (with `network.allow`). Platform-mediated permissions
  (`crm.*`, `email.send`, `knowledge.*`, …), `dependencies.resources` and content-only skills are refused with
  `permission_not_supported_yet` for now. Each action becomes a platform tool named `<id with - as _>__<action>`,
  which must fit in 64 characters.

## 1. Log in

```bash
tapaworker login --token                    # paste the token; input is hidden
tapaworker whoami                           # who you are, your scopes and when the token expires
```

The CLI checks the token with the registry before storing it in the OS keychain (or an encrypted file when no
keychain exists). Tokens are never printed. In CI, set `TAPAWORKER_TOKEN` or pipe the token to
`tapaworker login --token-stdin`.

Two registries exist. The `default` profile is production (`https://api.tapaworker.in/registry`); the built-in
`staging` profile is `https://staging-api.tapaworker.in/registry`. Use `--profile staging` on any command, or make it
the default with `tapaworker configure --profile staging --use`. They have separate catalogues: publish to staging
first, try it, then publish the same artifact to production.

## 2. Package and publish

```bash
tapaworker package                          # tests must say READY FOR REVIEW
tapaworker publish --wait --notes "Adds the forecast action"
```

`publish` first runs local checks on the artifact (archive rules, checksums, `content_digest`, the test report,
runtime, permissions, tool-name length), so obvious mistakes are reported before anything is uploaded. Then it
uploads the artifact straight to storage with its SHA-256 checksum, submits it, and with `--wait` follows
validation. Your token is sent only to the registry API, never to the upload URL.

```
› Publishing weather-tool@1.0.0 to https://api.tapaworker.in/registry (profile default, 412.3 KiB)
✓ Uploaded (upl_9b1c…)
✓ Submitted sub_4f2a… (validating)

submission  sub_4f2a…
resource    weather-tool@1.0.0
state       in_review (validation passed; waiting for a TapAworker reviewer)
```

If the resource answers a [missing-resource request](missing-resources.md), pass `--request req_…`.

## 3. Follow review

```bash
tapaworker status sub_4f2a…                 # or: tapaworker status weather-tool@1.0.0
tapaworker versions weather-tool
```

| State | What it means for you |
|---|---|
| `validating` | The registry is re-running the checks and the conformance suite |
| `validation_failed` | `status` lists the failed checks. Fix them, package, publish again (the same version number is allowed after a validation failure) |
| `in_review` | Waiting for a reviewer. Your own test results are shown to them, labelled as developer-reported |
| `changes_requested` | The reviewer's notes are in `status`. Publish a new version |
| `approved` | Deployed, and usable in TapAworker's own workspaces for trials |
| `published` | Installable by every workspace. Each workspace Owner approves its permissions and domains first |
| `deprecated` / `yanked` | See below |

The full state machine is in [`spec/lifecycle.md`](../spec/lifecycle.md).

## 4. Versions are immutable

Once uploaded, `id@version` never changes. To change anything, bump `version` and publish again. A version that adds
permissions or network hosts needs a fresh approval by each workspace Owner; until then their install stays on the
version they approved.

## 5. Deprecate or yank

```bash
tapaworker deprecate weather-tool@1.0.0 --replacement 1.1.0 --message "Use 1.1.0"
tapaworker yank weather-tool@1.0.1 --reason "Sends the API key in the URL" --yes
```

- **Deprecate**: existing installs keep working; the version leaves search and automatic picking.
- **Yank**: every install stops at once and the deployment is removed. It cannot be undone. Use it for security
  problems and data-corrupting bugs.

## 6. Requests from TapAworker

When Workers need a capability that does not exist, TapAworker staff publish a request:

```bash
tapaworker requests list
tapaworker requests show req_7f2a
tapaworker requests claim req_7f2a          # yours for 14 days
tapaworker publish --request req_7f2a --wait
tapaworker requests release req_7f2a        # give it back if you cannot finish
```

## How your code runs on the platform

- One isolated AWS Lambda function per resource version (512 MB, 30 s by default; the manifest may ask for less),
  with at most 10 concurrent invocations. Input and output are limited to 1 MB each.
- **No direct internet and no DNS.** Outbound HTTPS goes through the platform's egress proxy, which allows only the
  hosts in your `network.allow`, only on port 443, and never internal or cloud-metadata addresses. `ctx.fetch` in
  both SDKs uses the proxy automatically; another HTTP client works only if it honours `HTTPS_PROXY`.
- Secrets are encrypted with AWS KMS, decrypted only for the call, and passed in the invocation (never as environment
  variables, never in logs). The function itself has no AWS permissions.
- Output is treated as untrusted data by the platform, and errors map to the codes in
  [`spec/error-codes.yaml`](../spec/error-codes.yaml): use `CONFIG_MISSING` / `UNAUTHORIZED` when the workspace must
  fix its configuration, and `RATE_LIMITED` / `UPSTREAM_ERROR` (retryable) for transient upstream failures. The
  platform retries those once, and only for idempotent actions.

## Errors from the registry

The CLI prints the registry's error code and a hint. The most common:

| Code | Fix |
|---|---|
| `unauthorized` | The token is wrong, expired or revoked: ask staff for a new one, then `tapaworker login --token` |
| `forbidden` | The token lacks the scope, or you do not own the resource |
| `version_exists` | Bump the version |
| `id_taken` | Someone else (or a built-in resource) owns the id: choose another |
| `permission_not_supported_yet` | Only `internet.*` permissions are accepted in this release |
| `rate_limited` | 60 requests a minute per token, 20 uploads a day: wait |
| `api_version_unsupported` | Upgrade the CLI |

The API itself is documented in [`spec/registry-api.yaml`](../spec/registry-api.yaml) (OpenAPI 3.1).
