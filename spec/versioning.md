# Versioning and compatibility

These things carry versions, and each changes independently.

| What | Where | Current |
|---|---|---|
| This specification | `spec/VERSION` | `1.11.0` |
| Manifest format | `schema_version` in every manifest | `"1.11"` (`"1.0"` to `"1.10"` still accepted) |
| Invocation protocol | `protocol` in requests and responses | `tapaworker.invoke/1` |
| Describe protocol | `protocol` | `tapaworker.describe/1` |
| Platform gateway | path prefix `/v1` ([`platform-gateway.schema.json`](platform-gateway.schema.json)) | `v1` |
| A resource | `version` in its manifest (semver) | per resource |

## The specification (`spec/VERSION`)

Semver:

- **Patch**: clarifications, more conformance fixtures, documentation fixes. No validator behaviour changes for valid manifests.
- **Minor**: additive changes. New optional manifest fields, new permissions in the vocabulary, new error-code `details`, new optional request/context fields. The manifest `schema_version` gets a new minor (`"1.1"`).
- **Major**: removing or changing the meaning of a field, permission or error code. This needs a new manifest major (`"2.0"`) and/or a new protocol version (`tapaworker.invoke/2`).

SDKs declare which spec version they implement (`tapaworker.SPEC_VERSION` in Python, `SPEC_VERSION` in TypeScript).

## Manifest `schema_version`

- A validator for spec `X.Y` accepts every `schema_version` `"X.0"` … `"X.Y"`. Any other value fails with `unsupported_schema_version` before schema validation.
- Manifests declare the **lowest** version that contains every feature they use. The CLI never rewrites `schema_version` silently. `tapaworker migrate` (future) upgrades explicitly.
- A minor `schema_version` only adds optional fields. A `"1.0"` manifest is therefore always a valid `"1.1"` manifest, with the same meaning.
- The platform keeps accepting every `schema_version` of the current major, and at least the previous major for 12 months after a new major ships.

## Protocols

- Implementations MUST ignore unknown fields in requests and responses within the same protocol version. This lets the platform add optional context fields (as a spec minor) without breaking deployed resources.
- The platform sends the highest protocol version that the resource's SDK supports. The SDK version is recorded in the artifact (`provenance.json` / `test-results.json`).
- Error codes are closed within a protocol version. New codes need a new protocol version. Until then, new failure modes use the closest existing code plus `details`, with `details.reason` from the list in [`error-codes.yaml`](error-codes.yaml) (`reasons`).
- The platform gateway (`/v1`) only adds ops and optional fields within `v1`; an incompatible change gets `/v2`.

## Permissions vocabulary

- Adding a permission: spec minor.
- Changing a permission's `risk` or `implies`: spec minor (it affects review, not existing manifests).
- Removing or renaming a permission: spec major. Old names stay accepted as aliases for the deprecation window.

## Resource versions

Resource versions follow semver, and the registry enforces it. See the "Semver obligations" section of [lifecycle.md](lifecycle.md). Dependency ranges (`dependencies.resources[].version`, workflow `uses`) use the npm-style subset in SPEC.md §2.6. A range without an upper bound, such as `>=1.0.0` or `*`, gets a warning, because a new major can break the dependent resource.

## SDK compatibility

- `tapaworker-resource-sdk` (Python) and `@tapaworker/resource-sdk` (TypeScript) follow semver. An SDK major may raise the minimum language version.
- Each SDK supports the spec major it was built for. Any SDK `1.x` runs manifests with `schema_version` `"1.0"`.
- Spec 1.1 adds no manifest fields: `"1.1"` marks a resource that relies on the platform gateway capabilities (`ctx.crm`, `ctx.email`, `ctx.calendar`, knowledge writes, dependency calls). SDK 0.3.0 and later implement spec 1.1 and accept both values.
- Spec 1.12 (always in quotes) adds a role's `helpers`: the Worker may split a task over temporary helpers (SPEC.md 2.3i), `outcomes`: the results it is hired for (SPEC.md 2.3j), and `channels`: where it can write to people (SPEC.md 2.3k). It also lets a background action run up to 900 seconds instead of 300. SDK 0.9.0 implements it.
- Spec 1.11 (always in quotes) adds `connects_to`: the outside system a resource connects to (SPEC.md 2.4). SDK 0.8.0 implements it.
- Spec 1.10 (it comes after 1.9; always in quotes) adds a role's `lists`: the records a Worker keeps for a business (SPEC.md 2.3h). SDK 0.7.0 implements it.
- Spec 1.9 adds an action's `effect` (sends, books, writes, deletes, spends) and the eval checks `calls` and `does_not_call`; an action with `side_effects: external` needs 2 such evals before the registry publishes it (SPEC.md 2.3g). SDK 0.6.0 implements it.
- Spec 1.8 adds the `worker` type (a packaged Worker: a role with the skills, policies and voice it brings along; SPEC.md 2.3f). SDK 0.4.0 implements it too.
- Spec 1.7 adds the `voice` type (an ElevenLabs default or Voice Library voice for phone Workers; SPEC.md 2.3e) and `role.voice`. Voices need no evals: the platform runs voice checks. SDK 0.4.0 implements it too.
- Spec 1.6 adds the `role` type (a job built on a platform base role; SPEC.md 2.3d), publishable with at least 3 evals. SDK 0.4.0 implements it too.
- Spec 1.5 adds the `policy` type (a rule a Worker follows; it only restricts; SPEC.md 2.3c), publishable with at least 3 evals. SDK 0.4.0 implements it too.
- Spec 1.4 adds the optional top-level `evals` (quality tests the platform runs; SPEC.md 2.3b) and makes content-only skills publishable with at least 3 of them. SDK 0.4.0 implements it too.
- Spec 1.3 adds the optional top-level `results` (result types a resource defines; SPEC.md 2.3a). SDK 0.4.0 and later implement spec 1.3 (0.4.0 is the first release with both 1.2 and 1.3). The platform removes `results` from the manifest it deploys, so the function also runs on an older runtime layer.
- Spec 1.2 adds one optional action field, `background` (long jobs, tasks only). SDK 0.4.0 and later implement spec 1.2 and accept all three values. The platform removes `background` from the manifest it deploys, so a function built for spec 1.2 also runs on an older runtime layer.
- Supported language versions: Python 3.11, 3.12, 3.13; Node.js 20, 22. A language version is dropped only in an SDK major release, and no earlier than six months after the upstream end of life.
