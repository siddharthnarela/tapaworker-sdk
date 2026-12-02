# TapAworker SDK

[![ci](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/ci.yml) [![codeql](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/codeql.yml/badge.svg)](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/codeql.yml) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/siddharthnarela/tapaworker-sdk/badge)](https://scorecard.dev/viewer/?uri=github.com/siddharthnarela/tapaworker-sdk)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![spec 1.1](https://img.shields.io/badge/spec-1.1-informational)](spec/SPEC.md)

Build capabilities ("**resources**") for TapAworker **Workers**, the AI employees businesses hire on TapAworker. Write them in **TypeScript** or **Python**, and use one CLI, `tapaworker`, for both.

A resource is a tool, an integration, an AI skill, a workflow, a data connector or a knowledge processor. It declares what it can do in a manifest (`tapaworker.resource.yaml`): its actions with JSON Schemas, its permissions from a fixed vocabulary, the hosts it may call (there is no internet by default), and the configuration and secrets it needs. The SDKs enforce that contract locally, in exactly the way the platform will in production.

```bash
npm install --global @tapaworker/cli
tapaworker create --language python --template http-api-tool --name "Weather now" --install
cd weather-now
tapaworker dev        # playground at http://localhost:4799
tapaworker test       # READY FOR REVIEW / NOT READY
tapaworker package    # dist/weather-now-0.1.0.tapaworker.tgz
```

> Pre-release: the packages are not on npm or PyPI yet. Use them from a clone of this repository, as described in the [quickstart](docs/quickstart.md).

## What is in this repository

| Path | What |
|---|---|
| [`spec/`](spec/) | The resource specification: manifest schema, `tapaworker.invoke/1` protocol, permissions, error codes, artifact format, lifecycle, versioning, conformance fixtures |
| [`packages/cli`](packages/cli) | `@tapaworker/cli`: the `tapaworker` command |
| [`packages/resource-sdk`](packages/resource-sdk) | `@tapaworker/resource-sdk`: build resources in TypeScript |
| [`packages/testing`](packages/testing) | `@tapaworker/testing`: invoke helpers, fake fetch, conformance runner, test report |
| [`packages/manifest`](packages/manifest) | `@tapaworker/manifest`: manifest loader and validator |
| [`packages/security`](packages/security) | `@tapaworker/security`: secret scanning, dependency audits, static analysis, manifest risk review |
| [`packages/python-sdk`](packages/python-sdk) | `tapaworker-resource-sdk` (import `tapaworker`): build resources in Python |
| [`packages/python-testing`](packages/python-testing) | `tapaworker-testing`: pytest plugin, fakes, conformance, review report |
| [`templates/`](templates/) | Starter projects for `tapaworker create`, in both languages (10 each) |
| [`examples/`](examples/) | Complete, tested resources: currency tool, page summariser, REST integration, workflow |
| [`actions/resource-action`](actions/resource-action) | GitHub Action: validate, test, build, package, publish (`siddharthnarela/tapaworker-sdk/actions/resource-action`) |
| [`repo-templates/`](repo-templates/) | GitHub repository templates for resource authors |
| [`docs/`](docs/) | Guides and references |

## Documentation

- [Quickstart](docs/quickstart.md) · [Concepts](docs/concepts.md) · [CLI reference](docs/cli-reference.md)
- [TypeScript SDK](docs/sdk-typescript.md) · [Python SDK](docs/sdk-python.md)
- [Testing](docs/testing.md) · [Security](docs/security.md) · [Packaging](docs/packaging.md) · [Troubleshooting](docs/troubleshooting.md)
- [Publishing](docs/publishing.md) · [From a missing resource to a published one](docs/missing-resources.md) · [What's coming](docs/whats-coming.md)

## Security model in one paragraph

Resource code is treated as untrusted. A resource reaches the network only through `ctx.fetch`, which allows https only, allowlisted hosts only, methods permitted by its `internet.*` permission, and re-checks every redirect. It reads secrets only through `ctx.secrets`, and those values are redacted from logs, errors and output. `tapaworker test` blocks hard-coded secrets, dangerous APIs (`eval`, subprocesses, raw sockets) and risky manifests. On the platform, resources will run on AWS Lambda behind an egress allowlist, with KMS-encrypted secrets resolved per invocation, and with human review for high-risk permissions. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Status

The developer toolkit (spec 1.1, both SDKs, the CLI, the security checker) builds, tests and packages resources, and since 0.2.0 the CLI publishes them to the TapAworker registry (invite-only). Since 0.3.0 resources can use the workspace's CRM, email, calendar and knowledge base, and call other resources, through the platform gateway. See [What's coming](docs/whats-coming.md) for what the registry supports today.

## Publishing

TapAworker staff invite you and give you a developer token. Then:

```bash
tapaworker login --token                      # verified with the registry, stored in the OS keychain
tapaworker package && tapaworker publish --wait
tapaworker status <sub_id>                    # validation report and the reviewer's decision
```

The registry re-runs every check in a sandbox, runs the conformance suite against your deployed function, and a TapAworker reviewer approves it. This release accepts Python 3.12 and Node.js 22 code resources with `internet.*` permissions. The full guide: [docs/publishing.md](docs/publishing.md); the API: [spec/registry-api.yaml](spec/registry-api.yaml).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, changesets and the release process, and follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Using published resources on the TapAworker platform requires a TapAworker account and the workspace permissions to install them.

## License

[Apache-2.0](LICENSE)
