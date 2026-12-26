# Publishing to the TapAworker registry

The registry takes a packaged resource (`dist/<id>-<version>.tapaworker.tgz`), re-runs every check in a sandbox,
deploys it as an isolated function, runs the platform conformance suite against that function, and queues it for a
TapAworker reviewer. Once it is approved and published, the workspaces you open it to can use it.

## Before you start

- **A developer account and a token.** [Get an account](teams-and-access.md#get-an-account), sign in to the [developer portal](https://developers.tapaworker.in) and make a token (`twp_…`) under **CLI tokens** ([scopes and limits](teams-and-access.md#cli-tokens)).
- **The current CLI**: `npm install --global @tapaworker/cli@latest` (0.4.1 or later).

### What the registry accepts

| Type | Needs | Not accepted yet |
|---|---|---|
| Code: `tool`, `integration`, `workflow`, `data_connector`, `knowledge_processor`, `skill` with actions | **Python 3.12** or **Node.js 22** | Workflow steps with `when` or `on_error: retry` |
| `skill` without code (spec 1.4) | At least 3 quality tests; `SKILL.md` with the five sections | |
| `policy` (spec 1.5) | At least 3 quality tests; rules that only restrict | |
| `role` (spec 1.6) | At least 3 quality tests; a supported base role | Roles for task Workers |
| `voice` (spec 1.7) | An ElevenLabs default or Voice Library voice | Cloned voices |
| `worker` (spec 1.8) | At least 3 quality tests; up to 5 skills, 5 policies and a voice | |

The content types are explained in [Skills, policies, roles, voices and Workers](content.md).

**Permissions** for code: `internet.read`, `internet.write` (with `network.allow`), `knowledge.read`, `knowledge.write`, `crm.read`, `crm.write`, `email.send`, `calendar.read` and `calendar.write`, plus other published resources in `dependencies.resources`. `files.*`, `sheets.*`, `messaging.send`, `payments.*`, `database.*` and `workspace.*` are refused with `permission_not_supported_yet`.

**Names**: each action becomes a platform tool named `<id with - as _>__<action>`, which must fit in 64 characters.

`tapaworker publish` checks all of this locally before it uploads anything.

## 1. Log in

```bash
tapaworker login --token                    # paste the token; input is hidden
tapaworker whoami                           # who you are, your scopes and when the token expires
```

The CLI checks the token with the registry before storing it in the OS keychain (or an encrypted file when no
keychain exists). Tokens are never printed. In CI, set `TAPAWORKER_TOKEN` or pipe the token to
`tapaworker login --token-stdin`.

The `default` profile is the production registry (`https://api.tapaworker.in/registry`), and tokens from the portal
work there. Publishing to it is safe: a version reaches customers only after it is approved and published, and only
the customers you open it to. TapAworker also runs a separate staging registry with its own catalogue and its own
tokens (`--profile staging`); ask your TapAworker contact if you need to use it.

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
| `in_review` | Waiting for a reviewer. Your own test results are shown to them, labelled as developer-reported. The reviewer must tick every permission you request (and sees your dependencies) before approving. For content, the reviewer runs your [quality tests or voice checks](content.md#quality-tests-evals); they must pass |
| `changes_requested` | The reviewer's notes are in `status`. Publish a new version |
| `approved` | Signed and deployed, and usable in TapAworker's own workspaces for trials, in **safe mode** (below) |
| `published` | Ready for the workspaces you open the resource to (next section). For code, each workspace Owner approves its permissions and domains first |
| `deprecated` / `yanked` | See below |

The full state machine is in [`spec/lifecycle.md`](../spec/lifecycle.md).

### Open it to customers

A new resource is **private**, also after it is published (a resource that answers a request starts public). In the
portal, under **My resources**, choose **Shared** to let in single customers with a code, or **Public** for every
workspace. See [Who can use a resource](teams-and-access.md#who-can-use-a-resource).

## 4. Versions are immutable

Once uploaded, `id@version` never changes. To change anything, bump `version` and publish again. A version that adds
permissions, network hosts or dependencies needs a fresh approval by each workspace Owner; until then their install
stays on the version they approved.

**Signing.** When the reviewer approves, the platform signs the approved artifact (its SHA-256, `content_digest`, id,
version and environment) with an ECDSA key held in AWS KMS. Every deploy checks the bytes and the signature against
the platform's pinned public key first, so an artifact changed after approval, or approved for staging, never runs in
production. You do nothing for this, and nothing is added to your `.tapaworker.tgz`.

## Dependencies

List the other published resources you call in `dependencies.resources` and call them with
`ctx.resources.invoke("<id>", action, input)`:

```yaml
dependencies:
  resources:
    - {id: page-summary, version: "^1.0.0"}
```

- The dependency must be published (or approved, for trials) in the same registry, and the range must match one of
  its versions. A dependency on yourself, a cycle, or a chain deeper than 3 is refused.
- Installing your resource installs its dependencies in the same workspace too, on **one** combined approval card.
- A dependency runs with **its own** permissions and limits, never yours, and its cost is charged to the same task.
  Its output is untrusted data.
- If its version is yanked, your calls to it fail with `NOT_FOUND` (`details.reason: "yanked"`): handle it.

## Limits and safe mode

Platform permissions have per-install limits (defaults; they can be raised per workspace):

| Permission | Per call | Per day | Counted |
|---|---|---|---|
| `email.send` | 20 | 200 | recipients (`to` + `cc`) |
| `crm.write` | 50 | 500 | upserted contacts and notes |

Over a limit the call fails with `PERMISSION_DENIED` and `details {reason: "approval_required", permission, window,
limit, requested}`, and nothing is sent. Inside a task the workspace Owner gets an approval card (it expires after
72 hours); once approved, the task re-runs with the limit lifted (up to 500 per call). Writes that already succeeded
are not repeated, thanks to the SDK's idempotency keys, but design actions so a re-run is harmless anyway. In calls and
chats there is no one to ask, so the call stays refused. One invocation may make at most 100 platform calls.

**Safe mode** applies while a version is `approved` but not `published`: it runs only in TapAworker's own
workspaces, email to addresses outside `@tapaworker.in` is captured instead of sent (`captured` in the result), and
CRM and calendar calls use TapAworker's test accounts. Check `captured` in your trials.

## 5. Deprecate or yank

```bash
tapaworker deprecate weather-tool@1.0.0 --replacement 1.1.0 --message "Use 1.1.0"
tapaworker yank weather-tool@1.0.1 --reason "Sends the API key in the URL" --yes
```

You can also do this in the portal: **My resources**, then **Versions** on the resource's page. There, yanking is called *Withdraw*.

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

- Content has no code, so this section is about code resources.
- One isolated AWS Lambda function per resource version (up to 512 MB and 30 s; a
  [background action](concepts.md#background-actions) may take up to 900 s), with at most 10 concurrent invocations. Input and output are limited to 1 MB each.
- **No direct internet and no DNS.** Outbound HTTPS goes through the platform's egress proxy, which allows only the
  hosts in your `network.allow`, only on port 443, and never internal or cloud-metadata addresses. `ctx.fetch` in
  both SDKs uses the proxy automatically; another HTTP client works only if it honours `HTTPS_PROXY`.
- **Platform capabilities** (`ctx.knowledge`, `ctx.crm`, `ctx.email`, `ctx.calendar`, `ctx.resources`) reach the
  platform gateway through the same proxy with a per-invocation token. The gateway re-checks the install, the
  approved version, your permissions and the limits on every call, and logs counts only (never the payload).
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
| `unauthorized` | The token is wrong, expired or revoked: make a new one in the portal, then `tapaworker login --token` |
| `forbidden` | The token lacks the scope, or the resource belongs to another account: tokens belong to the [team](teams-and-access.md#teams) they were made in |
| `version_exists` | Bump the version |
| `id_taken` | Someone else (or a built-in resource) owns the id: choose another |
| `permission_not_supported_yet` | The platform does not support the permission yet (`files.*`, `sheets.*`, ...): see [What the registry accepts](#what-the-registry-accepts) |
| `evals_required` | A skill, policy, role or Worker without code needs at least 3 `evals` |
| `skill_sections_missing` | The skill's Markdown lacks one of the five headings, or a Worker's bundled skill file is missing from `docs/` |
| `content_unsafe` | The text tells a Worker to ignore its rules, reveal its instructions, pass as a human, collect passwords or card numbers, or skip approvals: remove it |
| `visibility_in_use` | Another developer's published resource depends on yours, so it has to stay public |
| `workflow_branch_not_supported` / `workflow_retry_not_supported` | Remove `when` / `on_error: retry` from the workflow's steps |
| `dependency_invalid` / `undeclared_dependency` | A dependency is unpublished, yourself, part of a cycle or too deep, or a step uses one that is not declared |
| `rate_limited` | 60 requests a minute per token, 20 uploads a day ([fewer for a new account](teams-and-access.md#new-accounts)): wait |
| `new_account_limit` | A [new account](teams-and-access.md#new-accounts) can claim one request at a time |
| `name_required` | Your account has no name yet. Add it under **Profile** in the portal: customers see who made a resource |
| `api_version_unsupported` | Upgrade the CLI |

The API itself is documented in [`spec/registry-api.yaml`](../spec/registry-api.yaml) (OpenAPI 3.1).
