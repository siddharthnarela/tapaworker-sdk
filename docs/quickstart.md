# Quickstart

In about ten minutes you will create a resource in TypeScript or Python, run it locally, test it, package it and publish it.

Building a skill, a policy, a role, a voice or a complete Worker? Those have no code: install the CLI, then go to [Skills, policies, roles, voices and Workers](content.md).

## 1. Install the CLI

You need **Node.js 20 or 22**, also for Python resources.

```bash
npm install --global @tapaworker/cli
tapaworker --version        # 0.4.1 or later
```

To run it without installing: `npx @tapaworker/cli <command>`.

## 2. Create a TypeScript resource

```bash
tapaworker create --language typescript --template http-api-tool --name "Weather now"
cd weather-now
npm install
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

Commit the `package-lock.json` that `npm install` writes: the dependency audit needs it.

Run `tapaworker create --list` to see every template: `basic-tool`, `http-api-tool`, `web-research-tool`, `api-integration`, `oauth-integration`, `ai-skill`, `workflow`, `data-connector`, `database-connector` and `knowledge-processor`.

## 3. Create a Python resource

You need **Python 3.12**, the version the platform runs. (The SDK itself also supports 3.11 and 3.13.)

### Python packages

The two Python packages are not on PyPI yet. Until they are, build them once from the release and tell pip where they are:

```bash
python3.12 -m pip wheel --no-deps -w ~/tapaworker-wheels \
  "git+https://github.com/siddharthnarela/tapaworker-sdk@v0.5.0#subdirectory=packages/python-sdk" \
  "git+https://github.com/siddharthnarela/tapaworker-sdk@v0.5.0#subdirectory=packages/python-testing"
export PIP_FIND_LINKS=~/tapaworker-wheels        # add this line to your shell profile
```

`create --install`, `tapaworker build` and `pip install -r requirements.txt` all use that folder from then on.

### The project

```bash
tapaworker create --language python --template http-api-tool --name "Weather now py" --install
cd weather-now-py
source .venv/bin/activate
```

`--install` creates `.venv` and installs the SDK, your `requirements.txt` and pytest. To use another interpreter than `python3`, set `TAPAWORKER_PYTHON`. The layout matches the TypeScript one: `src/resource.py` holds `resource = Resource()` with `@resource.action("...")` handlers that use Pydantic models, and `tests/` holds pytest tests.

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

## 7. Publish it

Publishing needs a [developer account](teams-and-access.md#get-an-account). Make a token in the [developer portal](https://developers.tapaworker.in) under **CLI tokens**, then:

```bash
tapaworker login --token          # paste the token; input is hidden
tapaworker publish --wait
```

The registry runs every check again and a TapAworker reviewer approves the version. New resources are **private**: choose who can use yours in the portal, under **My resources**. See [Publishing](publishing.md) and [Portal, teams and access](teams-and-access.md).

## 8. Put it in CI

Add the GitHub Action to your repository, or start from a [repository template](../repo-templates/):

```yaml
- uses: siddharthnarela/tapaworker-sdk/actions/resource-action@v0.5.0
```

It runs `validate`, `test`, `build` and `package` on every push, and can submit the result when you push a version tag. See [the action's README](../actions/resource-action/README.md). For Python resources the action works once the Python packages are on PyPI.

## Next

- [Skills, policies, roles, voices and Workers](content.md): what you can publish without code
- [Concepts](concepts.md): resources, actions, permissions, network, configuration, lifecycle
- [TypeScript SDK](sdk-typescript.md) · [Python SDK](sdk-python.md)
- [Examples](../examples/): a currency tool, a page summariser, a REST integration and a workflow
