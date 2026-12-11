# What's coming

The registry is open for invited developers ([Publishing](publishing.md)). Here is what exists today and what does not yet.

| Area | Today | Coming |
|---|---|---|
| **Spec** | Spec 1.1: manifest 1.0/1.1, `tapaworker.invoke/1`, `tapaworker.describe/1`, the platform gateway (`platform-gateway.schema.json`), permissions, error reasons, artifact format, conformance fixtures (invoke, platform, workflow templates), the registry API (`spec/registry-api.yaml`) | Minor additions announced through `spec/VERSION` (see [versioning](../spec/versioning.md)) |
| **SDKs** | TypeScript and Python SDKs with the same context, local runner, testing packages; conformance against any runner (`customRunnerTarget`) | `tapaworker migrate` for future manifest versions |
| **CLI** | Build, test and package; `login`, `whoami`, `publish`, `status`, `versions`, `info`, `search`, `deprecate`, `yank`, `requests` | Developer-side `deploy` / `rollback` are not planned: TapAworker deploys, and workspace Owners approve |
| **Registry** | Invite-only; staff-created, scoped, expiring tokens; checksum-verified uploads; server-side validation in a sandbox; conformance against the deployed function; one reviewer who ticks every permission, no self-approval; KMS-signed approvals checked before every deploy | Self-service developer sign-up and a web portal |
| **Permissions** | Code resources on Python 3.12 and Node.js 22 with `internet.*`, `knowledge.*`, `crm.*`, `email.send` and `calendar.*` (limits, Owner approval over a limit, safe mode before publishing), `dependencies.resources`, workflows without `when` / `retry`; content-only skills (spec 1.4), policies (spec 1.5) and roles on a base role (spec 1.6) with evals; voices (spec 1.7), ElevenLabs default and Voice Library voices; packaged Workers (spec 1.8) the platform runs before review | `files.*`, `sheets.*`, `messaging.send`, `payments.*`, `database.*`, `workspace.*`; workflow branches and retries; task-worker base roles; cloned voices |
| **Distribution** | Published versions are picked automatically or installed by staff; workspace Owners approve one permissions card per resource and its dependencies; deprecate and yank | Release channels inside one registry |
| **Runtime** | One AWS Lambda per resource version, no internet except through an egress proxy limited to `network.allow`, KMS-encrypted secrets per call, timeouts, concurrency limits, retries only for idempotent actions | More runtimes and memory sizes |
| **Missing resources** | Requests routed to developers through the CLI, linked to submissions, closing the gap on approval ([flow](missing-resources.md)) | Payouts are not planned |

The manifest, the invocation protocol and the artifact format are versioned contracts. A resource that passes `tapaworker test` and packages cleanly is what the registry accepts.
