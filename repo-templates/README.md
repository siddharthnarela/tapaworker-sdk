# Repository templates

Two ready-to-use GitHub repositories for resource authors. Each is a working `basic-tool` resource, plus CI that uses [the TapAworker resource action](../actions/resource-action/), Dependabot, and README badges.

| Template | Contents |
|---|---|
| [`typescript/`](typescript/) | `src/index.ts`, node:test tests, `package.json` scripts, `.github/workflows/tapaworker.yml` |
| [`python/`](python/) | `src/resource.py`, pytest tests, `requirements.txt` + `pyproject.toml`, `.github/workflows/tapaworker.yml` |

The workflow runs `tapaworker validate`, `test`, `build` and `package` on every push and pull request, and uploads the artifact and the test and security reports. On a `v*` tag it also runs `publish --channel staging`, which reports **registry not available yet** until the registry launches. The run neither fails nor claims to have published.

## Publishing them as GitHub template repositories

The owner does this once per language:

1. Create `tapaworker/resource-template-typescript` (and `-python`), and copy the folder's contents to the repository root.
2. In *Settings → General*, tick **Template repository**.
3. In the copy, replace `OWNER/REPO` in the README badges with the real repository, so that the template's own badge works.

## How they are generated

They are not edited by hand. `node repo-templates/build.mjs` runs `tapaworker create --template basic-tool` for each language and lays the files from `_overlay/` on top: the workflow, Dependabot, and the README header with badges. CI regenerates them and fails if the committed copies are stale.

Until the first npm release, the TypeScript template has no `package-lock.json`. The action then installs without a lockfile, and with `strict-security: true` the build fails because the dependency audit cannot run. After the first release, run `npm install` in `repo-templates/typescript` and commit the lockfile (or have each new repository do so), as its README says.
