# TapAworker developer documentation

Build what TapAworker **Workers** use: tools, integrations, workflows, data connectors and knowledge processors in TypeScript or Python, and skills, policies, roles, voices and complete Workers without code. One CLI, `tapaworker`, covers all of them.

These pages describe **SDK and CLI 0.4.1** and specification 1.8.

## Start here

1. [Quickstart](quickstart.md): install the CLI, create a resource in each language, test it, package it
2. [Concepts](concepts.md): resources, actions, permissions, the network allowlist, platform capabilities (CRM, email, calendar, knowledge, other resources), configuration and secrets, workspaces, departments and Workers, lifecycle, versioning
3. [Skills, policies, roles, voices and Workers](content.md): what you can publish without code, with examples to copy
4. [Examples](../examples/): five complete, tested code resources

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
| [Publishing](publishing.md) | Log in, publish, follow review, open it to customers, deprecate and yank; dependencies, signing, limits and safe mode; how your code runs on the platform |
| [Portal, teams and access](teams-and-access.md) | The developer portal, CLI tokens, working as a team, and private, shared and public resources |
| [From a missing resource to a published one](missing-resources.md) | How a gap in TapAworker Admin becomes a resource request, and how it gets filled |
| [What's available and what's coming](whats-coming.md) | What works today, and what does not exist yet |

## Reference

- [Resource specification](../spec/SPEC.md): the normative contract (manifest, `tapaworker.invoke/1`, platform gateway, runner protocol)
- [Permissions vocabulary](../spec/permissions.yaml) · [Error codes and reasons](../spec/error-codes.yaml) · [Platform gateway schema](../spec/platform-gateway.schema.json) · [Artifact format](../spec/artifact.md) · [Lifecycle](../spec/lifecycle.md) · [Registry API](../spec/registry-api.yaml) · [Versioning](../spec/versioning.md)
- [GitHub Action](../actions/resource-action/README.md) · [Repository templates](../repo-templates/README.md)
