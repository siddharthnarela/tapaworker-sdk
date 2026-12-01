# Quickstart

In about ten minutes you will create a resource in TypeScript and in Python, run it locally, test it, and package it.

## 1. Install the CLI

You need **Node.js 20 or 22** for the CLI. Python resources also need **Python 3.11, 3.12 or 3.13**.

```bash
npm install --global @tapaworker/cli
tapaworker --version
```

> **Before the first public release.** The packages are not on npm or PyPI yet. Use them from a clone of this repository instead:
>
> ```bash
> git clone https://github.com/siddharthnarela/tapaworker-sdk && cd tapaworker-sdk
> npm ci && npm run build
> npm link -w @tapaworker/manifest -w @tapaworker/resource-sdk -w @tapaworker/testing -w @tapaworker/security -w @tapaworker/cli
> ```
>
> That puts `tapaworker` on your PATH. Then:
>
> - **TypeScript projects**: run `npm link @tapaworker/resource-sdk @tapaworker/testing @tapaworker/cli` instead of `npm install`.
> - **Python projects**: `tapaworker create --install` detects the clone and installs the SDK and testing packages from it. To set up an existing project by hand, run this inside its virtualenv: `pip install -e <clone>/packages/python-sdk -e <clone>/packages/python-testing pytest`. The `tapaworker-resource-sdk` line in the template's `requirements.txt` resolves only after the first PyPI release, so until then the dependency audit for Python reports an error rather than a pass.

## 2. Create a TypeScript resource

```bash
tapaworker create --language typescript --template http-api-tool --name "Weather now"
cd weather-now
npm install          # before the first release: npm link ... (see above)
```

You get:

```
tapaworker.resource.yaml   the manifest: actions, permissions, network allowlist, configuration
src/index.ts               Resource.create({ actions: { ... } }) with Zod input/output schemas
schemas/                   JSON Schemas referenced by the manifest
tests/*.test.ts            node:test tests using @tapaworker/testing
config.example.yaml        non-secret settings for local runs  (copy to config.yaml)
.env.example               secrets for local runs              (copy to .env, git-ignored)
```

Run `tapaworker create --list` to see every template: `basic-tool`, `http-api-tool`, `web-research-tool`, `api-integration`, `oauth-integration`, `ai-skill`, `workflow`, `data-connector`, `database-connector` and `knowledge-processor`.

## 3. Create a Python resource

```bash
tapaworker create --language python --template http-api-tool --name "Weather now py" --install
cd weather-now-py
source .venv/bin/activate
```

`--install` creates `.venv` and installs the SDK, your `requirements.txt` and pytest. The layout matches the TypeScript one: `src/resource.py` holds `resource = Resource()` with `@resource.action("...")` handlers that use Pydantic models, and `tests/` holds pytest tests.

## 4. Run it locally

```bash
tapaworker validate            # manifest schema, semantic rules, referenced files
tapaworker dev                 # watches files; playground at http://localhost:4799 plus a prompt
```

At the `dev` prompt, type an action and its input:

```
> get_current_weather {"latitude": 19.07, "longitude": 72.88}
```

The CLI runs your code with the **same runner the platform uses**, over the stdin/stdout JSON protocol. Permissions, the network allowlist, configuration and the input and output schemas are all enforced. A request to a host outside `network.allow` fails with `PERMISSION_DENIED`, just as it would in production.

## 5. Test it

```bash
tapaworker test
```

```
Manifest Validation:   PASSED (1/1)
Action Registration:   PASSED (6/6)
Input Validation:      PASSED (7/7)
Output Validation:     PASSED (1/1)
Permission Validation: PASSED (4/4)
Security Checks:       PASSED (4/4)
Execution Tests:       PASSED (3/3)

Result: READY FOR REVIEW
```

`tapaworker test` checks the manifest and the conformance rules, runs your action examples, checks permissions, runs the [security checks](security.md) and runs your own tests (node:test or pytest). It writes the standard report to `.tapaworker/test-results.json`. Any failed check, including a `block` security finding, makes the result **NOT READY**. See [Testing](testing.md).

## 6. Package it

```bash
tapaworker package
# dist/weather-now-0.1.0.tapaworker.tgz
```

`package` runs the tests again, bundles the code (one ESM file for TypeScript, vendored wheels for Python), and writes the artifact with its manifest, test report, SBOM, provenance and checksums. See [Packaging](packaging.md).

## 7. Put it in CI

Add the GitHub Action to your repository, or start from a [repository template](../repo-templates/):

```yaml
- uses: siddharthnarela/tapaworker-sdk/actions/resource-action@v0.1.0
```

It runs `validate`, `test`, `build` and `package` on every push. Its publish step submits to the staging registry when you give it a developer token. See [the action's README](../actions/resource-action/README.md).

## Next

- [Concepts](concepts.md): resources, actions, permissions, network, configuration, lifecycle
- [TypeScript SDK](sdk-typescript.md) · [Python SDK](sdk-python.md)
- [Examples](../examples/): a currency tool, a page summariser, a REST integration and a workflow
