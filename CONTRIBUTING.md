# Contributing

Thanks for helping build the TapAworker developer toolkit. This guide covers setting up the repository, the checks a change must pass, and how releases work.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md), never in an issue.

## Repository layout

| Path | What | Language |
|---|---|---|
| `spec/` | The canonical resource specification, schemas and conformance fixtures | YAML/JSON/Markdown |
| `packages/manifest`, `resource-sdk`, `testing`, `cli`, `security` | npm packages `@tapaworker/*` | TypeScript |
| `packages/python-sdk`, `python-testing` | PyPI packages `tapaworker-resource-sdk`, `tapaworker-testing` | Python |
| `templates/` | Starter projects used by `tapaworker create` | both |
| `examples/` | Complete, tested example resources | both |
| `actions/resource-action/` | The `siddharthnarela/tapaworker-sdk/actions/resource-action` GitHub Action | YAML/Bash |
| `repo-templates/` | GitHub repository templates for resource authors | both |
| `docs/` | User documentation | Markdown |

`spec/` is the source of truth. A behaviour change starts there (with conformance fixtures), and then both SDKs follow.

## Setup

You need Node.js 20 or 22 (with npm 10 or later) and Python 3.11, 3.12 or 3.13.

```bash
npm ci                                   # installs every npm workspace
npm run build                            # builds all TypeScript packages

python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt -e packages/python-sdk -e packages/python-testing
export TAPAWORKER_PYTHON="$PWD/.venv/bin/python"
```

## Checks

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the following on Node 20/22 and Python 3.11/3.12/3.13. Run them locally before you push:

```bash
# TypeScript
npm run lint
npm run typecheck
npm run test:unit
npm run test:e2e                         # creates projects from every template and runs the CLI end to end

# Python (lint, strict typing, tests per package; four test files that start subprocesses carry `# ruff: noqa: S603`)
ruff check . && ruff format --check .
mypy packages/python-sdk/src packages/python-testing/src
(cd packages/python-sdk && pytest) && (cd packages/python-testing && pytest)

# Cross-cutting (need `npm run build` and TAPAWORKER_PYTHON pointing at a Python with both packages installed)
npm run check:spec                       # every packaged copy of spec/ matches spec/ (incl. python sync_spec.py --check)
npm run test:conformance                 # spec fixtures against both SDKs through one harness
npm run test:examples                    # tapaworker validate + test on every example
node scripts/build-python-templates.mjs  # python -m build on every rendered Python template
node repo-templates/build.mjs && git diff --exit-code repo-templates
node scripts/check-workflows.mjs         # workflow/action syntax, SHA-pinned actions, OIDC-only publishing
```

The shared development virtualenv is `.venv` at the repository root. Until the first PyPI release, templates and examples install the SDK from this repository (`pip install -e packages/python-sdk -e packages/python-testing`). Their `requirements.txt` files name `tapaworker-resource-sdk`, which resolves only after that release.

Style rules are in `.editorconfig`, `eslint.config.js`, `ruff.toml` and `mypy.ini`. Keep runtime dependencies few and pinned. Every dependency of the SDKs ends up inside customers' resources.

## Pull requests

- Keep each pull request focused on one change, and include tests. A bug fix comes with a test that fails without it.
- If you change a published npm package, add a changeset: run `npx changeset`, choose the bump and write one line for the changelog. Python-only changes do not need a changeset; mention them in the PR description.
- If you change behaviour defined in `spec/`, update the spec, the conformance fixtures and both SDKs in the same pull request. A change to one SDK alone is not accepted.
- Never commit credentials, even fake ones that look real. Tests that need secret-shaped values build them at runtime (see `packages/security/test/helpers/fixtures.ts`).

## Releasing

All packages are released together, with one version number:

| Registry | Packages | Versioned by |
|---|---|---|
| npm | `@tapaworker/manifest`, `resource-sdk`, `testing`, `security`, `cli` | [changesets](https://github.com/changesets/changesets), `fixed` group in `.changeset/config.json` |
| PyPI | `tapaworker-resource-sdk`, `tapaworker-testing` | `scripts/release/bump-python.mjs` (same version, PEP 440 spelling) |

To cut a release:

```bash
git switch main && git pull
npx changeset version                     # bumps npm versions, writes CHANGELOG.md files, consumes .changeset/*.md
node scripts/release/bump-python.mjs      # gives the Python packages the same version (e.g. 0.2.0, or 0.2.0rc1 for 0.2.0-rc.1)
npm install                               # refreshes package-lock.json
git commit -am "Release v0.2.0"
git tag v0.2.0 && git push origin main v0.2.0
```

The tag starts [`.github/workflows/release.yml`](.github/workflows/release.yml), which:

1. checks that every package (and the resource action's default CLI version) carries the tag's version (`scripts/release/check-versions.mjs`);
2. runs the full CI (`ci.yml`);
3. builds the release artifacts once: npm tarballs that are installed and smoke-tested outside the repository (`scripts/smoke-packed.mjs`), Python sdists and wheels (`twine check --strict`), `SHA256SUMS`, and a GitHub build-provenance attestation for each file;
4. after a reviewer approves the `release` environment, publishes those exact tarballs to npm (`npm publish --provenance`, trusted publishing; versions already on npm are skipped; a prerelease tag uses the `next` dist-tag) and the Python distributions to PyPI (trusted publishing, PEP 740 attestations);
5. installs the packages back from npm and PyPI in a clean environment and runs `npm audit signatures`;
6. creates a GitHub release with generated notes and every artifact attached.

Before the first real tag, rehearse: *Actions → release → Run workflow* on `main` runs every step (CI, packing, smoke test, `npm publish --dry-run`) without uploading anything.

No registry token is stored anywhere. If a job fails halfway, fix the cause and re-run the failed jobs; versions that were already published are skipped.

### One-time setup for the repository owner

Do these steps once, before the first tag. Every value must match exactly, because the registries compare them with the claims in GitHub's OIDC token.

| Setting | Value |
|---|---|
| Repository | `siddharthnarela/tapaworker-sdk` |
| Workflow file | `release.yml` |
| Environment | `release` |

**GitHub** (repository settings; already applied to this repository through the API, listed here for reference):

1. *Environments → New environment →* `release`. Add **required reviewers** (the release managers). Under *Deployment branches and tags*, choose *Selected branches and tags* and add the tag rule `v*`.
2. *Rules → Rulesets*: protect tags matching `v*`, so that only maintainers can create them, and protect `main` (require the `ci-ok` check, no force-pushes or deletion).
3. *Code security*: enable **Private vulnerability reporting** (SECURITY.md relies on it), plus Dependabot alerts and secret scanning with push protection.
4. *Actions → General*: set *Workflow permissions* to **read repository contents** (the workflows ask for more only where needed).

**npmjs.com**:

1. Create the organization **`tapaworker`** (scope `@tapaworker`) and add the maintainers with 2FA required.
2. npm lets you add a trusted publisher only to a package that already exists. Run `npm login`, then `bash scripts/release/npm-bootstrap.sh`. It publishes an empty placeholder (`0.0.0-bootstrap.0`, README only) for each of the five packages, so every real version comes from CI with provenance.
3. For each package (`@tapaworker/manifest`, `@tapaworker/resource-sdk`, `@tapaworker/testing`, `@tapaworker/security`, `@tapaworker/cli`), open *Settings → Trusted publishing → GitHub Actions* and enter organization/user `siddharthnarela`, repository `tapaworker-sdk`, workflow filename `release.yml`, environment `release`.
4. Then, in each package's *Settings → Publishing access*, choose **"Require two-factor authentication and disallow tokens"**. Trusted publishing keeps working, and no token can publish.

Provenance is generated automatically. Anyone can check it with `npm audit signatures` or on the package page ("Built and signed on GitHub Actions").

**pypi.org**:

1. Create the organization or account that will own the projects, with 2FA.
2. For each project, add a trusted publisher. For new projects, use *Your account → Publishing → Add a new pending publisher*, which creates the project on first upload. For existing projects, use *Manage → Publishing*. Enter:
   - PyPI project name: `tapaworker-resource-sdk` (then again for `tapaworker-testing`)
   - Owner: `siddharthnarela`
   - Repository name: `tapaworker-sdk`
   - Workflow name: `release.yml`
   - Environment name: `release`
3. In GitHub *Settings → Secrets and variables → Actions → Variables*, add `PYPI_ENABLED` = `true`. Until this variable exists, releases skip PyPI and publish to npm and GitHub only.
4. Do not create API tokens for these projects. The publish action produces PEP 740 attestations automatically.

**The GitHub Action** is used straight from this repository as `siddharthnarela/tapaworker-sdk/actions/resource-action@vX.Y.Z`. Each release tag publishes it; see [`actions/resource-action/README.md`](actions/resource-action/README.md#publishing-the-action).

### Versioning rules

- Before 1.0, a minor bump may break the API. Say so in the changeset.
- The SDKs declare the spec version they implement. A spec minor bump means an SDK minor bump at least.
- `spec/VERSION` is versioned on its own (see `spec/versioning.md`). It is not tied to the package version.

## Updating the permission vocabulary

`packages/security/src/vocabulary.generated.ts` is generated from `spec/permissions.yaml` with `npm run sync-spec -w @tapaworker/security`. A unit test fails if the two drift apart.
