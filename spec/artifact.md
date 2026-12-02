# Package artifact: `<id>-<version>.tapaworker.tgz`

`tapaworker build` produces one language-independent artifact per resource version at `dist/<id>-<version>.tapaworker.tgz`. The platform's registry accepts only this format. It is a gzip-compressed POSIX tar archive. Every member path is relative, uses `/` as the separator and contains no `..`. Symlinks and device files are not allowed. Every regular file has mode `0644`, owner `0:0` and a fixed mtime (the `SOURCE_DATE_EPOCH`, or `0`), so that the same input gives byte-identical builds.

## Layout

```
manifest.json               resolved manifest (schemas inlined, defaults applied) + artifact block
tapaworker.resource.yaml    the source manifest, unchanged
schemas/                    every schema file the manifest references, at its original relative path
docs/                       README.md, generated ACTIONS.md, and instructions (SKILL.md) for skills
code/                       language-specific code bundle (below)
test-results.json           the standard test report (see "Test report")
sbom.json                   CycloneDX 1.5 JSON software bill of materials
provenance.json             how and from what the artifact was built
checksums.sha256            sha256 of every other file
signature.json              RESERVED: added by the platform at publish time; a build MUST NOT include it
```

### `manifest.json`

The `tapaworker.describe/1` manifest, plus an `artifact` object:

```json
{
  "schema_version": "1.0", "id": "weather-tool", "version": "1.0.0", "...": "...",
  "artifact": {
    "format": "tapaworker.artifact/1",
    "spec_version": "1.0.0",
    "content_digest": "sha256:9f2c...",
    "built_at": "2026-12-01T10:00:00Z"
  }
}
```

`content_digest` is computed as follows:

1. Take the lines of `checksums.sha256` for every file except `manifest.json`, `checksums.sha256` and `signature.json`.
2. Sort the lines by path (bytewise).
3. Join them with `\n`, add a trailing `\n`, and take the SHA-256 of the result.

It identifies the content regardless of archive encoding, and it is what the platform signs.

### `code/`

| Language | Contents |
|---|---|
| Python | `code/src/...` (the project's source tree, preserving the `runtime.entry` path), plus either `code/vendor/` (dependencies installed with `pip install --target` for the Lambda platform `manylinux2014_x86_64`/`aarch64` and `runtime.version`) or `code/requirements.lock` (fully pinned with hashes). Optionally a wheel of the project in `code/wheels/`. |
| TypeScript | `code/index.mjs`: a single ESM bundle of the entry and its dependencies, targeting `runtime.version`, plus `code/index.mjs.map`. Native addons are not supported. |

The runtime starts the code with the language's runner (section 4 of SPEC.md), with `code/` as the project root and the manifest from `manifest.json`.

### `test-results.json`

The standard test report written by the SDK test tools (`tapaworker_testing` / `@tapaworker/testing`):

```json
{
  "format": "tapaworker.test-report/1",
  "resource": {"id": "weather-tool", "version": "1.0.0"},
  "sdk": {"language": "python", "name": "tapaworker-resource-sdk", "version": "0.1.0"},
  "generated_at": "2026-12-01T10:00:00Z",
  "sections": [
    {"name": "Manifest Validation", "status": "passed", "checks": [{"name": "schema", "status": "passed", "message": ""}]},
    {"name": "Action Registration", "status": "passed", "checks": []},
    {"name": "Input Validation", "status": "passed", "checks": []},
    {"name": "Output Validation", "status": "passed", "checks": []},
    {"name": "Permission Validation", "status": "passed", "checks": []},
    {"name": "Security Checks", "status": "passed", "checks": []},
    {"name": "Execution Tests", "status": "passed", "checks": []}
  ],
  "summary": {"passed": 24, "failed": 0, "warnings": 1, "skipped": 0},
  "result": "READY_FOR_REVIEW"
}
```

`status` is `passed`, `failed`, `warning` or `skipped`. `result` is `READY_FOR_REVIEW` when no check failed; otherwise it is `NOT_READY`. The human summary prints each section with ✓, ✗ or ! per check, then `READY FOR REVIEW` or `NOT READY`.

### `sbom.json`

A CycloneDX 1.5 JSON document (`bomFormat: "CycloneDX"`, `specVersion: "1.5"`). Its `metadata.component` is the resource (`type: "application"`, `name` = id, `version`), and `components` lists every bundled dependency with its `purl` (`pkg:pypi/...` or `pkg:npm/...`) and, where known, its license and hashes.

### `provenance.json`

```json
{
  "format": "tapaworker.provenance/1",
  "builder": {"name": "@tapaworker/cli", "version": "0.1.0"},
  "build": {"started_at": "...", "finished_at": "...", "host_os": "darwin", "language_version": "3.12.7"},
  "source": {"git_commit": "3f1c2ab...", "git_dirty": false, "repository": "https://github.com/acme/weather"},
  "inputs": {"manifest_sha256": "...", "dependency_file_sha256": "..."}
}
```

`git_*` fields are `null` when the project is not a git repository.

### `checksums.sha256`

One line per file in the `sha256sum` format: `<64 lowercase hex>  <path>`. The file covers every member except itself and `signature.json`, and its lines are sorted by path.

### `signature.json` (reserved)

Reserved for a signature carried inside the archive. Builders MUST NOT create it. Since spec 1.1 the platform signs each approved version outside the archive instead (see [lifecycle.md](lifecycle.md#immutability): a KMS ECDSA signature over `artifact_sha256`, `content_digest`, id, version and environment, checked before every deploy).

## Verification by the registry

On upload, the registry checks the following, and any failure sets the status `validation_failed` (see lifecycle.md):

1. The archive rules above are met.
2. Every checksum matches.
3. `content_digest` matches.
4. `manifest.json` validates, including the semantic rules.
5. `id`/`version` match the file name.
6. `test-results.json` says `READY_FOR_REVIEW`.
