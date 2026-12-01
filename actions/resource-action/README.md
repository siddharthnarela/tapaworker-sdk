# TapAworker resource action (`siddharthnarela/tapaworker-sdk/actions/resource-action`)

A composite GitHub Action that runs the whole TapAworker resource pipeline for a TypeScript or Python resource:

1. installs `@tapaworker/cli` (pinned) and reads the manifest (`tapaworker inspect --json`);
2. sets up Node (and Python, at the manifest's `runtime.version`) and installs the project's dependencies;
3. `tapaworker validate`;
4. `tapaworker test`: the standard report (`tapaworker.test-report/1`) and the security checks. For Python, also `python -m tapaworker_testing report --run-tests --json`. Then `@tapaworker/security --strict`, so a skipped audit fails the job;
5. `tapaworker build` and `tapaworker package` → `dist/<id>-<version>.tapaworker.tgz`;
6. uploads the artifact plus `test-results.json` and `security-report.json`;
7. optionally `tapaworker publish --channel staging`.

**The publish step is gated.** The TapAworker registry does not exist yet, so `tapaworker publish` exits with code 2 and `registry_unavailable`. The action turns that into a notice and a "skipped: registry not available yet" line in the job summary, and sets the output `published=unavailable`. It does not fail your build and does not pretend to have published. When the registry launches, the same step publishes, with no change to your workflow. Any other publish failure fails the job.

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
          channel: staging
          registry-token: ${{ secrets.TAPAWORKER_TOKEN }}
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
| `publish` | `false` | Run the publish step |
| `channel` | `staging` | Release channel |
| `registry-token` | | Token for publishing. Pass a secret; it is piped to `tapaworker login --token-stdin`. |
| `upload-artifact` | `true` | Upload the artifact and reports |

## Outputs

`resource-id`, `version`, `language`, `artifact` (path of the `.tgz`), `test-report` (path of the report), and `published` (`true`, `false` or `unavailable`).

## Security notes

- Every third-party action inside it is pinned to a commit SHA, and this repository's CI checks that.
- The token is passed through an environment variable and stdin, never on a command line.
- Give the calling job `permissions: contents: read`. The action needs nothing more.

## Publishing the action

The action lives in this repository, so it is always tested together with the CLI it wraps. Workflows use it by path and tag:

```yaml
- uses: siddharthnarela/tapaworker-sdk/actions/resource-action@v0.1.0
```

Every SDK release tag (`vX.Y.Z`) therefore also publishes a matching version of the action. Bump `cli-version`'s default together with each SDK release (`scripts/release/check-versions.mjs` checks this). A Marketplace listing needs a repository with `action.yml` at its root. If we want one later, copy `action.yml`, `read-manifest.mjs`, this README and `LICENSE` into a separate repository and tag it in step with the SDK.
