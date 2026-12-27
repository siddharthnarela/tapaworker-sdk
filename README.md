# TapAworker SDK

[![ci](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/ci.yml) [![codeql](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/codeql.yml/badge.svg)](https://github.com/siddharthnarela/tapaworker-sdk/actions/workflows/codeql.yml) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/siddharthnarela/tapaworker-sdk/badge)](https://scorecard.dev/viewer/?uri=github.com/siddharthnarela/tapaworker-sdk)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![spec 1.12](https://img.shields.io/badge/spec-1.12-informational)](spec/SPEC.md)

**Build AI Workers, and the tools they use, for [TapAworker](https://tapaworker.in).**

Businesses hire AI Workers on TapAworker. With this SDK you make a complete Worker, the know-how and rules it follows, or the tools it works with. You try everything on your own computer first, then publish it.

| You want to build | Start with | Code? |
|---|---|---|
| A complete AI Worker, a skill or a rule | [Your first Worker, without code](packages/cli/README.md#your-first-worker-without-code) | No |
| A tool or integration in TypeScript | [Your first tool, in 5 minutes](packages/cli/README.md#your-first-tool-in-5-minutes) | Yes |
| A tool or integration in Python | [Quickstart for Python](docs/quickstart.md#3-create-a-python-resource) | Yes |

```bash
npm install --global @tapaworker/cli
tapaworker create        # asks a few questions and makes a project that works
cd <your project>
npm install              # TypeScript projects
tapaworker dev           # try it at http://localhost:4799
tapaworker test          # READY FOR REVIEW, or what to fix
tapaworker package       # the file you publish
```

Everything you build is called a **resource**. Its manifest, `tapaworker.resource.yaml`, says what it can do and what it may touch: its actions, its permissions, the addresses it may call, and the settings and keys it needs. Nothing else is allowed, on your computer and on the platform alike.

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
- [Skills, policies, roles, voices and Workers](docs/content.md) · [Portal, teams and access](docs/teams-and-access.md)
- [Testing](docs/testing.md) · [Security](docs/security.md) · [Packaging](docs/packaging.md) · [Troubleshooting](docs/troubleshooting.md)
- [Publishing](docs/publishing.md) · [From a missing resource to a published one](docs/missing-resources.md) · [What's available and what's coming](docs/whats-coming.md)

## Security model in one paragraph

Resource code is treated as untrusted. A resource reaches the network only through `ctx.fetch`, which allows https only, allowlisted hosts only, methods permitted by its `internet.*` permission, and re-checks every redirect. It reads secrets only through `ctx.secrets`, and those values are redacted from logs, errors and output. `tapaworker test` blocks hard-coded secrets, dangerous APIs (`eval`, subprocesses, raw sockets) and risky manifests. On the platform, resources run on AWS Lambda behind an egress allowlist, with KMS-encrypted secrets resolved per invocation, and with human review of every version. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Status

The current version is 0.9 (specification 1.12). It builds, tests, packages and publishes code resources in TypeScript and Python, and content without code: skills, policies, roles, voices and complete Workers. Publishing needs a [developer account](docs/teams-and-access.md#get-an-account). See [What's available and what's coming](docs/whats-coming.md).

## Publishing

Make a token in [Forge](https://forge.tapaworker.in) under **CLI tokens**. Then:

```bash
tapaworker login --token                      # verified with the registry, stored in the OS keychain
tapaworker package && tapaworker publish --wait
tapaworker status <sub_id>                    # validation report and the reviewer's decision
```

The registry re-runs every check in a sandbox, runs the conformance suite against your deployed function, and a TapAworker reviewer approves it. New resources are private until you share them or make them public. The full guide: [docs/publishing.md](docs/publishing.md); the API: [spec/registry-api.yaml](spec/registry-api.yaml).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, changesets and the release process, and follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Using published resources on the TapAworker platform requires a TapAworker account and the workspace permissions to install them.

## License

[Apache-2.0](LICENSE)
