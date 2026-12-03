# TapAworker developer documentation

Build **resources** (tools, integrations, AI skills, workflows, data connectors and knowledge processors) that TapAworker Workers use. You can write them in TypeScript or Python, and one CLI, `tapaworker`, covers both.

## Start here

1. [Quickstart](quickstart.md): install the CLI, create a resource in each language, test it, package it
2. [Concepts](concepts.md): resources, actions, permissions, the network allowlist, platform capabilities (CRM, email, calendar, knowledge, other resources), configuration and secrets, workspaces, departments and Workers, lifecycle, versioning
3. [Examples](../examples/): five complete, tested resources

## Guides

| Guide | For |
|---|---|
| [TypeScript SDK](sdk-typescript.md) | `Resource.create`, the context, `ctx.fetch` rules, platform capabilities (`ctx.crm`, `ctx.email`, `ctx.calendar`, `ctx.knowledge`, `ctx.resources`), errors, secrets, OAuth, workflows |
| [Python SDK](sdk-python.md) | `Resource()` and `@resource.action`, Pydantic models, the context, `ctx.fetch` rules, platform capabilities |
| [Testing](testing.md) | `tapaworker test`, the standard report, fakes (HTTP, CRM, email, calendar, knowledge, other resources), `tapaworker.mocks.json`, fixtures in both languages |
| [Security](security.md) | What the security checker blocks and why, dependency audits, allowlisting |
| [Packaging](packaging.md) | The `.tapaworker.tgz` artifact, reproducible builds, verification |
| [Troubleshooting](troubleshooting.md) | Error codes and fixes |
| [CLI reference](cli-reference.md) | Every command and option |
| [Publishing](publishing.md) | Log in, publish, follow review, deprecate and yank; dependencies, signing, limits and safe mode; how your code runs on the platform |
| [From a missing resource to a published one](missing-resources.md) | How a gap in TapAworker Admin becomes a resource request, and how it gets filled |
| [Versions and support](versions.md) | Packages on npm and PyPI, which SDK versions the registry accepts, supported Python and Node.js versions |
| [What's coming](whats-coming.md) | What the registry and runtime support today, and what comes next |

## Reference

- [Resource specification](../spec/SPEC.md): the normative contract (manifest, `tapaworker.invoke/1`, platform gateway, runner protocol)
- [Permissions vocabulary](../spec/permissions.yaml) · [Error codes and reasons](../spec/error-codes.yaml) · [Platform gateway schema](../spec/platform-gateway.schema.json) · [Artifact format](../spec/artifact.md) · [Lifecycle](../spec/lifecycle.md) · [Registry API](../spec/registry-api.yaml) · [Versioning](../spec/versioning.md)
- [GitHub Action](../actions/resource-action/README.md) · [Repository templates](../repo-templates/README.md)
