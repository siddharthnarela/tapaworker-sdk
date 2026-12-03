# Versions and support

Which SDK versions you can build with, where to get them, and which ones the TapAworker registry accepts when you
publish.

## Packages

Every package is released together, from one tag `vX.Y.Z`, with the same version number.

| Package | Registry | Language |
|---|---|---|
| `@tapaworker/cli`, `@tapaworker/resource-sdk`, `@tapaworker/testing`, `@tapaworker/manifest`, `@tapaworker/security` | npm | TypeScript / Node.js |
| `tapaworker-resource-sdk` (imports as `tapaworker`), `tapaworker-testing` (imports as `tapaworker_testing`) | PyPI | Python |

Prereleases use the npm spelling `X.Y.Z-rc.N` on npm (dist-tag `next`) and the PEP 440 spelling `X.Y.ZrcN` on PyPI.
Both registries receive the packages through trusted publishing from this repository's `release` workflow, with
provenance (npm) and attestations (PyPI); no one uploads by hand.

> **Before the first public release** the packages are on neither registry yet. Install them from a clone of this
> repository as the [quickstart](quickstart.md) describes. After the release, `pip install tapaworker-resource-sdk
> tapaworker-testing` and `npm install @tapaworker/resource-sdk` work as usual.

## SDK versions the registry accepts

When you `tapaworker publish`, the registry reads the SDK version your resource was built and tested with (from
`test-results.json`, or from the SDK package in `sbom.json`) and checks it against its accepted range.

| SDK | Accepted by the registry | What it adds |
|---|---|---|
| 0.1.x | yes | Resources, actions, `ctx.fetch`, secrets, configuration, `tapaworker test` / `package` |
| 0.2.x | yes | Registry CLI: `login`, `publish`, `status`, `requests`, `deprecate`, `yank` |
| 0.3.x | yes | Platform capabilities: `ctx.knowledge`, `ctx.crm`, `ctx.email`, `ctx.calendar`, `ctx.resources` (dependencies) |
| 0.4.0 and later | not yet | |

The accepted range today is **`>=0.1.0 <0.4.0`**.

- A version outside the range fails verification with `sdk_out_of_range`. Upgrade (or, for a future version, wait
  until the registry accepts it) and publish again.
- When the registry cannot find the SDK version at all, it adds the warning `sdk_unknown` and a reviewer looks at it.
- The range is checked when a version is uploaded. Versions already approved or published keep running when the
  range moves on.
- Platform capabilities need SDK 0.3.0 or later: an older SDK has no `ctx.crm`, `ctx.email`, and so on.
- While the SDK is `0.x`, a new minor version can change APIs. The registry starts accepting a new minor when the
  platform supports it; this page and the release notes say when.

## Language runtimes

| | On your machine (SDK, CLI, tests) | On the platform (where published resources run) |
|---|---|---|
| Python | 3.11, 3.12, 3.13 | 3.12 |
| Node.js | 20, 22 | 22 |

Set `runtime.version` in the manifest to the platform runtime (`"3.12"` or `"22"`).

## Specification versions

The manifest `schema_version`, the `tapaworker.invoke/1` protocol and the platform gateway `/v1` are versioned
separately from the packages. See [Versioning and compatibility](../spec/versioning.md).
