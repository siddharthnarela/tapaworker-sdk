# Resource lifecycle

Each **resource version** (`id@version`) moves through these statuses in the registry:

```
draft ──submit──▶ submitted ──▶ validating ──┬─▶ validation_failed ──(new version)──▶ …
                                             └─▶ pending_review ──┬─▶ approved ──publish──▶ published
                                                                  └─▶ (rejected: back to draft with reviewer notes)
published ──▶ deprecated ──▶ (still installable by pin, hidden from catalogue)
published | deprecated ──▶ suspended ──▶ published | revoked
any ──▶ revoked (terminal)
```

| Status | Meaning | Who moves it |
|---|---|---|
| `draft` | Uploaded or being edited; mutable; visible only to the author's organisation | Author |
| `submitted` | Frozen for review; the artifact can no longer change | Author (`tapaworker submit`) |
| `validating` | Automated checks run: artifact verification, manifest + semantic rules, the conformance suite, dependency and secret scanning, re-running tests in a clean sandbox | Platform |
| `validation_failed` | Automated checks failed; the report says why. Terminal for this version: fix and submit a new version (or the same version, if it was never published) | Platform |
| `pending_review` | Waiting for a human reviewer (depth depends on the highest permission/action risk) | Platform |
| `approved` | Review passed; ready to publish | Reviewer |
| `published` | Signed (`signature.json`) and installable from Silo | Author or reviewer (`tapaworker publish`) |
| `deprecated` | Still runs for workspaces that pin it; hidden from search; installers see the replacement (`deprecated_by`) | Author or platform |
| `suspended` | Temporarily blocked (security issue under investigation); invocations fail with `PERMISSION_DENIED`; reversible | Platform |
| `revoked` | Permanently blocked (malicious or critically broken). Terminal | Platform |

## Immutability

- An `id@version` that has reached `submitted` is immutable: its artifact and `content_digest` never change. Fixes need a new version.
- A version that never reached `published` MAY be re-submitted under the same number after `validation_failed` or a review rejection. A published version number is never reused, even after revocation.
- Resource `id`s are never reused after a resource is deleted.

## Channels

Published versions are released to **channels**:

- `staging`: available to workspaces' staging environments (`context.env = "staging"`) and for internal testing.
- `production`: available to production workspaces (`env = "prod"`).

A version is promoted `staging → production`; it is never published straight to production without passing through staging. Each channel has a "current" version per major version line. Workspaces install a resource with a version range (default `^<major>.0.0`) and the platform resolves the highest published version in their channel that satisfies it. Blueprints and workflows that pin an exact version keep that version until they are updated.

## Semver obligations

The registry compares each version with the previous published version of the same major line, and refuses the version when a check fails. The checks:

- **Patch** (`1.2.3 → 1.2.4`): input/output schemas unchanged, no new permissions, no new required configuration.
- **Minor** (`1.2.x → 1.3.0`): additive only: new actions, new optional input fields, new output fields, new optional configuration. Adding a permission is allowed only for a new action, and existing installs must re-approve before that action is usable.
- **Major** (`1.x → 2.0.0`): anything else (removing or renaming actions, making input stricter, removing output fields, new required configuration, changing an action's permissions, side_effects or risk upwards).
