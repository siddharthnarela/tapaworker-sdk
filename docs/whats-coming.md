# What's coming

This toolkit covers the developer's side of the lifecycle: create, run, test, check and package a resource. The platform side is still being built. Here is what exists today and what does not.

| Area | Today | Coming |
|---|---|---|
| **Spec** | Manifest 1.0, `tapaworker.invoke/1`, `tapaworker.describe/1`, permissions, artifact format, conformance fixtures | Minor additions announced through `spec/VERSION` (see [versioning](../spec/versioning.md)) |
| **SDKs** | TypeScript and Python SDKs with the same context, local runner, testing packages | `tapaworker migrate` for future manifest versions |
| **CLI** | `create`, `validate`, `inspect`, `docs`, `dev`, `test`, `build`, `package`; `configure`, `login`, `logout`, `whoami` store settings and tokens | `publish`, `search`, `info`, `versions`, `deploy`, `deployment-status`, `rollback` (today they exit with code 2: "registry not available yet") |
| **Security** | `@tapaworker/security`: secrets, dependencies, static analysis, manifest risk review | The same checks run server-side during validation |
| **Registry** | Not available | Upload artifacts, verify checksums and `content_digest`, enforce semver obligations against the previous version |
| **Publishing** | `tapaworker publish` and the GitHub Action's publish step report "registry not available yet" | Publish to `staging`, then promote to `production` |
| **Review** | Not available | Automated validation (conformance, re-run tests in a clean sandbox, scanning), then human review sized by risk, with reviewer notes in the CLI |
| **Distribution** | Not available | Signed artifacts (`signature.json`, KMS) installable from Silo; workspaces install by version range per channel; deprecation, suspension and revocation |
| **Runtime** | Local runner only (a subprocess, the same code the platform will run) | AWS Lambda per invocation, an egress allowlist enforced by infrastructure, KMS-encrypted secret references resolved per call, per-action timeouts and retries for idempotent actions |
| **Missing resources** | Admin lists gaps and staff fill them by hand ([flow](missing-resources.md)) | Requests routed to developers, linked to submissions, and rechecked automatically on publish |

What will not change: the manifest, the invocation protocol and the artifact format are versioned contracts. A resource that passes `tapaworker test` and packages cleanly today is what the registry will accept. Build against the spec now, and you can submit as soon as the registry opens.
