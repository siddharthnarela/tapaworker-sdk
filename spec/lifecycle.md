# Resource lifecycle

Each **resource version** (`id@version`) moves through these states in the registry. The developer API
(`registry-api.yaml`) reports them as `state` on submissions and versions.

```
uploaded ──▶ validating ──┬─▶ validation_failed            (fix, package, publish again)
                          └─▶ in_review ──┬─▶ changes_requested   (publish a new version)
                                          └─▶ approved ──publish──▶ published ──▶ deprecated
approved | published | deprecated ──yank──▶ yanked (terminal)
```

| State | Meaning | Who moves it |
|---|---|---|
| `uploaded` | The artifact was uploaded and submitted (`tapaworker publish`); validation has not started yet | Developer |
| `validating` | The registry re-runs every check in its sandbox: archive rules, checksums and `content_digest`, manifest and semantic rules, the rules of the current registry release, semver against the previous published version of the same major line, the security scan and SBOM, then the platform conformance suite against the version deployed as a candidate function | Platform |
| `validation_failed` | A check failed; the submission's report says which. Terminal for that upload | Platform |
| `in_review` | Validation passed; waiting for one TapAworker reviewer (never the submitter). The reviewer sees the developer-reported test results labelled as such: developer unit tests are not re-run server-side | Platform |
| `changes_requested` | The reviewer asked for changes (notes in the submission). Terminal for that version: publish a new version | Reviewer |
| `approved` | Review passed and the version is deployed. It can be installed only into TapAworker's own workspaces (for trials) until it is published | Reviewer |
| `published` | Installable by every workspace: automatic picking or a staff install, then the workspace Owner approves the permissions card | Reviewer (staff) |
| `deprecated` | Existing installs keep working; hidden from search and automatic picking; installers see the replacement, if any | Developer (owner) or staff |
| `yanked` | Withdrawn: every install stops at once, the deployment is removed, and it can never be installed again. Terminal | Developer (owner) or staff |

Only `published` versions appear in search and are picked automatically. An exact version that is
`approved`, `published` or `deprecated` can still be resolved by pin; a `yanked` version cannot.

## Immutability

- An `id@version` that has reached `uploaded` is immutable: its artifact and `content_digest` never change. Fixes need a new version.
- A version number is free again only after `validation_failed` (nothing was deployed). After `changes_requested`, `approved` or later, the number is used for good, even after `yanked`.
- The first developer whose submission is accepted owns the resource id; ids of built-in resources are reserved. Resource ids are never reused.
- **Signing (spec 1.1).** When a reviewer approves a version, the platform signs it: a canonical payload
  `tapaworker.artifact-signature/1` with `{resource_id, package_id, version, artifact_sha256, content_digest, env, signed_at}`
  (sorted keys, compact JSON) is hashed with SHA-256 and signed with ECDSA P-256 (`ECDSA_SHA_256`) by a KMS key that
  only the platform holds. The signature is stored next to the version (insert-only) and travels with every deploy.
  Before each deploy the platform re-checks the artifact bytes against `artifact_sha256`, the extracted content against
  `content_digest`, the id, version and environment, and the signature against the pinned public key; any mismatch
  stops the deploy (`signature_missing` / `signature_invalid`). Developers do nothing for this: the signature is not
  added to the `.tapaworker.tgz` (`signature.json` stays reserved and a build MUST NOT include it), and it covers exactly
  what the reviewer approved, so an artifact changed after approval can never be deployed.

## Environments and version ranges

Production (`https://api.tapaworker.in/registry`) and staging (`https://staging-api.tapaworker.in/registry`) are
separate registries with separate catalogues: a version published to staging is not visible in production. Test a
new version on staging first, then publish the same artifact to production.

Workspaces install a resource with a version range (default `^<major>.0.0`), and the platform resolves the highest
`published` version that satisfies it. A new version that adds permissions or network hosts needs a fresh Owner
approval; until then the install stays on the version that was approved. Blueprints that pin an exact version keep it
until they are updated. Release channels inside one registry are reserved for a later release.

## Semver obligations

The registry compares each version with the previous published version of the same major line, and refuses the version when a check fails. The checks:

- **Patch** (`1.2.3 → 1.2.4`): input/output schemas unchanged, no new permissions, no new required configuration.
- **Minor** (`1.2.x → 1.3.0`): additive only: new actions, new optional input fields, new output fields, new optional configuration. Adding a permission is allowed only for a new action, and existing installs must re-approve before that action is usable.
- **Major** (`1.x → 2.0.0`): anything else (removing or renaming actions, making input stricter, removing output fields, new required configuration, changing an action's permissions, side_effects or risk upwards).
