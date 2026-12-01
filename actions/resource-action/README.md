# TapAworker resource action (`siddharthnarela/tapaworker-sdk/actions/resource-action`)

A composite GitHub Action that runs the whole TapAworker resource pipeline for a TypeScript or Python resource:

1. installs `@tapaworker/cli` (pinned) and reads the manifest (`tapaworker inspect --json`);
2. sets up Node (and Python, at the manifest's `runtime.version`) and installs the project's dependencies;
3. `tapaworker validate`;
4. `tapaworker test`: the standard report (`tapaworker.test-report/1`) and the security checks. For Python, also `python -m tapaworker_testing report --run-tests --json`. Then `@tapaworker/security --strict`, so a skipped audit fails the job;
5. `tapaworker build` and `tapaworker package` → `dist/<id>-<version>.tapaworker.tgz`;
6. uploads the artifact plus `test-results.json` and `security-report.json`;
7. optionally `tapaworker publish --channel staging|production`: submits the artifact to the TapAworker registry for
   validation and review ([publishing guide](../../docs/publishing.md)).

**Publishing submits; it does not release.** Exit 0 means the registry accepted the upload (`published=submitted`, the
submission id in `submission-id`, a line in the job summary). The registry then validates it and a TapAworker reviewer
approves it; follow it with `tapaworker status <sub_id>`. The token goes to the CLI as `TAPAWORKER_TOKEN` only (no
`login`, nothing stored on the runner). Publishing needs `cli-version` 0.2.0 or later: an older CLI reports
`published=unavailable` without failing the job. Any other publish failure (local checks, a refused token,
`version_exists`, ...) fails the job.

## Usage

```yaml
name: tapaworker
on:
  push: { branches: [main], tags: ["v*"] }
  pull_request:
permissions:
  contents: read
jobs:
  resource:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with: { persist-credentials: false }
      - uses: siddharthnarela/tapaworker-sdk/actions/resource-action@v0.1.0
        with:
          publish: ${{ startsWith(github.ref, 'refs/tags/v') }}
          cli-version: "0.2.0"
          channel: staging          # or production
          registry-token: ${{ secrets.TAPAWORKER_TOKEN }}   # a developer token with registry:publish
```

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `working-directory` | `.` | Folder with `tapaworker.resource.yaml` (for monorepos) |
| `cli-version` | `0.1.0` | `@tapaworker/cli` version. The testing and security packages use the same version. |
| `node-version` | `22` | Node for the CLI. A TypeScript resource's `runtime.version` wins when set. |
| `python-version` | manifest `runtime.version` | Python for Python resources |
| `install-command` | | Replaces the default install (`npm ci`, or `pip install -r requirements.txt tapaworker-testing pip-audit`) |
| `strict-security` | `true` | Fail when a security check could not run, not only on `block` findings |
| `publish` | `false` | Submit the artifact to the registry |
| `channel` | `staging` | Which registry: `staging` (`https://staging-api.tapaworker.in/registry`) or `production` (`https://api.tapaworker.in/registry`) |
| `registry-token` | | Developer token (`twp_...`) with `registry:publish`. Pass a secret; it reaches the CLI as `TAPAWORKER_TOKEN`. |
| `upload-artifact` | `true` | Upload the artifact and reports |

## Outputs

`resource-id`, `version`, `language`, `artifact` (path of the `.tgz`), `test-report` (path of the report), `published` (`submitted`, `false` or `unavailable`) and `submission-id` (`sub_...`).

## Security notes

- Every third-party action inside it is pinned to a commit SHA, and this repository's CI checks that.
- The token is passed through an environment variable, never on a command line, and never written to disk.
- Give the calling job `permissions: contents: read`. The action needs nothing more.

## Publishing the action

The action lives in this repository, so it is always tested together with the CLI it wraps. Workflows use it by path and tag:

```yaml
- uses: siddharthnarela/tapaworker-sdk/actions/resource-action@v0.1.0
```

Every SDK release tag (`vX.Y.Z`) therefore also publishes a matching version of the action. Bump `cli-version`'s default together with each SDK release (`scripts/release/check-versions.mjs` checks this). A Marketplace listing needs a repository with `action.yml` at its root. If we want one later, copy `action.yml`, `read-manifest.mjs`, this README and `LICENSE` into a separate repository and tag it in step with the SDK.
