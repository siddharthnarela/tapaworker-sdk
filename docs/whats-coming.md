# What's coming

The registry is open for invited developers ([Publishing](publishing.md)). Here is what exists today and what does not yet.

| Area | Today | Coming |
|---|---|---|
| **Spec** | Manifest 1.0, `tapaworker.invoke/1`, `tapaworker.describe/1`, permissions, artifact format, conformance fixtures, the registry API (`spec/registry-api.yaml`) | Minor additions announced through `spec/VERSION` (see [versioning](../spec/versioning.md)) |
| **SDKs** | TypeScript and Python SDKs with the same context, local runner, testing packages; conformance against any runner (`customRunnerTarget`) | `tapaworker migrate` for future manifest versions |
| **CLI** | Build, test and package; `login`, `whoami`, `publish`, `status`, `versions`, `info`, `search`, `deprecate`, `yank`, `requests` | Developer-side `deploy` / `rollback` are not planned: TapAworker deploys, and workspace Owners approve |
| **Registry** | Invite-only; staff-created, scoped, expiring tokens; checksum-verified uploads; server-side validation in a sandbox; conformance against the deployed function; one reviewer, no self-approval | Self-service developer sign-up and a web portal |
| **Permissions** | Code resources with `internet.read` / `internet.write` on Python 3.12 and Node.js 22 | Platform-mediated permissions (`crm.*`, `email.send`, `knowledge.*`, …), `dependencies.resources` workflows, content-only skills through the registry |
| **Distribution** | Published versions are picked automatically or installed by staff; workspace Owners approve a permissions card; deprecate and yank | Signed artifacts (`signature.json`, KMS) and release channels inside one registry |
| **Runtime** | One AWS Lambda per resource version, no internet except through an egress proxy limited to `network.allow`, KMS-encrypted secrets per call, timeouts, concurrency limits, retries only for idempotent actions | More runtimes and memory sizes |
| **Missing resources** | Requests routed to developers through the CLI, linked to submissions, closing the gap on approval ([flow](missing-resources.md)) | Payouts are not planned |

The manifest, the invocation protocol and the artifact format are versioned contracts. A resource that passes `tapaworker test` and packages cleanly is what the registry accepts.
