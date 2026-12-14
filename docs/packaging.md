# Packaging

```bash
tapaworker package
# ✓ Packaged weather-now@0.1.0
#   dist/weather-now-0.1.0.tapaworker.tgz
#   content digest sha256:5ed8...
#   Tests: READY FOR REVIEW
```

`package` runs `tapaworker test`, builds the code, and writes **one language-independent artifact** per version: `dist/<id>-<version>.tapaworker.tgz`. The registry accepts only this format. The full specification is [`spec/artifact.md`](../spec/artifact.md).

## What is inside

```
manifest.json               resolved manifest (defaults applied, schemas inlined) + artifact block with content_digest
tapaworker.resource.yaml    your manifest, unchanged
schemas/                    referenced schema files
docs/                       README.md, generated ACTIONS.md, SKILL.md for skills, the bundled skills of a Worker
code/                       TypeScript: index.mjs (+ .map), one ESM bundle
                            Python: src/... plus vendor/ (dependencies for Lambda) or requirements.lock
                            content (policies, roles, voices, Workers, skills without actions): no code/
test-results.json           the tapaworker.test-report/1 report
sbom.json                   CycloneDX 1.5 bill of materials (every bundled dependency)
provenance.json             builder, build time, git commit and dirty flag, input hashes
checksums.sha256            sha256 of every other file
```

`signature.json` is **reserved**. A build never includes it: the platform keeps its signature of an approved version [next to the artifact](publishing.md#4-versions-are-immutable).

Builds are reproducible. Every file has mode 0644, owner 0:0 and a fixed mtime (`SOURCE_DATE_EPOCH`, or 0), so the same inputs give the same bytes. `content_digest` covers everything except `manifest.json`, `checksums.sha256` and `signature.json`. It identifies the content and is part of what the platform signs.

## Rules the packager enforces

- Tests must say `READY FOR REVIEW`. Otherwise packaging stops, unless you pass `--allow-not-ready`, and the registry would refuse that artifact anyway.
- `block` security findings stop packaging, because they fail the tests.
- No symlinks, no absolute paths, no `..`.
- Only code goes into `code/`. For TypeScript that is the esbuild bundle. For Python it is the top-level folder of `runtime.entry` (for example `src/`), minus caches, plus the vendored dependencies. Project-root files such as `.env`, `config.yaml`, `tests/` and `node_modules/` are not included. Never put secrets inside `src/`: the security checker blocks a `.env` found in an artifact.

## Python dependencies

`tapaworker build` and `package` install `requirements.txt` for the Lambda platform (`manylinux2014`, `x86_64` by default, `--arch arm64` for Graviton) into `code/vendor/`. This needs `pip` in the project's interpreter (`.venv` or `TAPAWORKER_PYTHON`). To try packaging on a machine where Lambda wheels are unavailable, use `--host-platform`. That artifact is only for local inspection.

## Verify an artifact

```bash
npx @tapaworker/security dist/weather-now-0.1.0.tapaworker.tgz
```

The security checker reads the archive in memory and verifies every checksum and the `content_digest`. It rejects unsafe paths, symlinks and a packaged `.env`, and scans the code for secrets. It also runs static analysis on Python sources (not on bundles or vendored code) and reviews `manifest.json`. A file changed after packaging shows up as `artifact.checksum-mismatch`.

## Versions

A version, once uploaded to the registry, is immutable. To change anything, bump `version` in the manifest and package again. The semver rules the registry enforces are in [Concepts → Versioning](concepts.md#versioning).
