# Concepts

This page explains the ideas you need before writing a resource. The normative rules are in [`spec/SPEC.md`](../spec/SPEC.md); this page links to the relevant sections.

## Workers, workspaces and departments

TapAworker is an AI workforce platform. Businesses hire **Workers**: AI employees that answer calls, qualify leads, book appointments, chase invoices, triage inboxes and so on.

- A **workspace** is one client company (the tenant). Everything a business owns lives in its workspace: Workers, knowledge, configuration, installed resources and granted permissions.
- A **department** sits inside a workspace (Sales, Support, Finance). Workers are hired into departments, and some context, such as business hours, comes from the department.
- A **Worker** does its job by calling **resources**. A Worker has no hidden powers: everything it can do in the outside world, it does through an installed resource whose permissions the workspace granted.

When a Worker calls a resource, the invocation carries who is calling (`workspace_id`, `department_id`, `worker_id`, `task_id`, ...). Your code reads these from the action context.

## Resources

A **resource** is a capability that Workers use. You build it with this SDK, and once it passes review it is published to **Silo**, TapAworker's resource library.

| Type | Use it for | Example |
|---|---|---|
| `tool` | One focused capability: calculate, look up, transform | Currency conversion, word counter |
| `integration` | A third-party service, usually with `auth` | CRM, calendar, email provider |
| `skill` | Know-how a Worker follows (`SKILL.md`), optionally with actions | "How to qualify a B2B lead" |
| `workflow` | Steps over this resource's actions and other resources | Normalise a lead, look it up, greet it |
| `data_connector` | Reads or syncs records from a data source | Postgres reader, Sheets sync |
| `knowledge_processor` | Turns documents into chunks, facts or metadata | PDF chunker, invoice fact extractor |
| `policy` | A rule a Worker follows; it can only restrict | "Never promise a refund" |
| `role` | A job a Worker does, on a platform base role | Clinic follow-up assistant |
| `voice` | How phone Workers sound | Warm receptionist, English and Hindi |
| `worker` | A complete Worker: a role with its skills, policies and voice | Clinic helper |

The last four, and skills without actions, have no code: see [Skills, policies, roles, voices and Workers](content.md). The rest of this page is mostly about resources with code.

Every resource is a project folder with a manifest, `tapaworker.resource.yaml`, at its root. TypeScript and Python resources are indistinguishable to the platform: both speak the same JSON protocol (`tapaworker.invoke/1`) and package into the same artifact format.

## Actions

A resource exposes one or more **actions**. An action takes a JSON input and returns a JSON output, and both are described by JSON Schema. In the SDKs you get typed inputs (Zod in TypeScript, Pydantic in Python), and the runner validates input and output against the manifest on every call.

Each action declares what it can do:

| Field | Meaning |
|---|---|
| `permissions` | Which platform permissions it needs (see below) |
| `side_effects` | `none` (pure computation), `read`, `write` (changes workspace data), `external` (acts in the outside world: sends, posts, pays) |
| `idempotent` | Whether repeating the call with the same input has no additional effect. Only idempotent actions are retried. |
| `risk` | `low`, `medium` or `high`. A `high` action must set `requires_approval: true`. |
| `requires_approval` | A person approves every call before it runs |

Write action descriptions for the Worker: it reads them to decide which tool to call. "Converts an amount between two currencies using today's ECB rate" works better than "Convert".

### Background actions

An action that takes longer than 30 seconds, such as a large report or an import, sets `background: true` and its own `timeout_seconds`, up to 900 (15 minutes). More than 300 needs SDK 0.9.0 and `schema_version: "1.12"`:

```yaml
schema_version: "1.2"
actions:
  - id: build_report
    background: true
    timeout_seconds: 240
    # ...
```

It runs only inside tasks that TapAworker's Manager gives a Worker, never during a live call or chat, and it cannot be a workflow step. Make it `idempotent` if you can: if the platform restarts while it runs, an idempotent job is run again, and any other is reported as interrupted.

### Result types

A resource can define the kind of deliverable it helps to produce, for example a lead list. The Manager may then ask a Worker for it, and what the Worker hands in is checked against your schema:

```yaml
schema_version: "1.3"
results:
  - id: lead_list
    name: Lead list
    description: Qualified leads with contact details and why each one fits. Use for prospecting tasks.
    schema:
      type: object
      properties:
        leads:
          type: array
          items:
            type: object
            properties: {name: {type: string}, company: {type: string}, why: {type: string}}
            required: [name, company, why]
      required: [leads]
```

Background actions and result types take effect in workspaces where the Manager is switched on. Details: [SPEC section 2.3](../spec/SPEC.md#23-actions).

## Permissions

Permissions come from a fixed vocabulary, [`spec/permissions.yaml`](../spec/permissions.yaml). You cannot invent new ones. A few examples:

| Permission | Risk | Allows |
|---|---|---|
| `internet.read` | medium | Outbound GET/HEAD/OPTIONS to the hosts in `network.allow` |
| `internet.write` | medium | Outbound requests with any method to those hosts |
| `knowledge.read` | low | Search the workspace knowledge base |
| `crm.write` | medium | Create or update CRM records |
| `email.send` | high | Send email on behalf of the workspace |
| `payments.read` | high | Read payment and invoice records |

Each action lists the permissions it needs, and the top-level `permissions` list must be exactly the union of the actions' lists. When a workspace installs your resource, its admin sees the permissions and grants them. At invocation time, an action whose permissions are not all granted fails with `PERMISSION_DENIED` before your code runs.

Request the least you need. Reviewers look harder at high-risk permissions, and so do the admins who decide whether to install your resource. A reviewer ticks every permission your resource requests before approving it.

## Platform capabilities

Some permissions are not about the internet: they give your code access to the workspace's own systems through the platform. Your code never holds those credentials and needs no `network.allow` entry for them.

| Capability | Permission | Does |
|---|---|---|
| `ctx.knowledge.search` / `addDocument`, `deleteDocument` (Python `add_document`, `delete_document`) | `knowledge.read` / `knowledge.write` | Search the workspace knowledge base; add documents to it and remove the ones you added |
| `ctx.crm.contacts.search`, `.get` / `.upsert`, `ctx.crm.notes.create` | `crm.read` / `crm.write` | The workspace's connected CRM (HubSpot today) |
| `ctx.email.send` | `email.send` | Email from TapAworker's sender on behalf of the workspace, one copy per recipient |
| `ctx.calendar.availability` / `.bookings.create`, `.cancel` | `calendar.read` / `calendar.write` | The workspace's connected calendar (Cal.com today) |
| `ctx.resources.invoke(id, action, input)` | the dependency is listed in `dependencies.resources` | Call another published resource; it runs with **its own** permissions |

Each call is checked twice: locally by the SDK (the action must declare the permission and the workspace must grant it, otherwise `PERMISSION_DENIED` with `details.reason: "permission_not_granted"` and nothing is sent), then by the platform's gateway. The gateway also applies **limits**: by default `email.send` allows 20 recipients per call and 200 per day per install, and `crm.write` 50 records per call and 500 per day. Over a limit the call is refused with `details.reason: "approval_required"`; inside a task the workspace Owner is asked to approve, and an approved re-run may go up to 500. Every call carries an idempotency key, so a re-run does not repeat emails or CRM writes that already went out.

A version that is approved but not yet published runs in **safe mode** in TapAworker's own workspaces: email to anyone outside `@tapaworker.in` is captured instead of sent, and CRM and calendar calls use TapAworker's test accounts.

Locally, all of this is faked: `tapaworker.mocks.json` for `tapaworker dev`, and `createFakePlatform` / the `fake_crm`, `fake_email`, `fake_calendar` fixtures in tests ([Testing](testing.md)). The wire contract is [SPEC §3.4](../spec/SPEC.md#34-platform-gateway).

## Network allowlist

Resources have **no internet access by default**. To call an API you need both:

1. `internet.read` (GET only) or `internet.write` (any method) on the action, and
2. the host in `network.allow`:

```yaml
permissions: [internet.read]
network:
  allow: [api.frankfurter.app, "*.wikipedia.org"]
```

Hosts are exact names, or a single leading wildcard label (`*.example.com` matches `a.example.com` and `a.b.example.com`, but not `example.com`). IP addresses, ports, schemes and a bare `*` are not allowed. Only `https` is allowed (`http` only for `localhost` during local development).

Make every request with `ctx.fetch`. It enforces the allowlist and the permissions **locally too**, so a forbidden call fails in your tests with `PERMISSION_DENIED` exactly as it would in production. Every redirect hop is checked. The platform runtime (AWS Lambda with an egress allowlist) enforces the same policy at the infrastructure level, so a raw socket or `requests.get` cannot get around it. The security checker blocks such calls before you ship.

## Configuration and secrets

Anything a workspace must supply goes under `configuration`:

```yaml
configuration:
  required:
    - {key: api_key, description: "API key from Settings > API", secret: true}
  optional:
    - {key: units, description: "metric or imperial", default: metric}
auth:
  type: api_key
```

- **Non-secret** values arrive in the invocation's `config`. Read them with `ctx.config.get("units")` or `ctx.config.require(...)`.
- **Secret** values (`secret: true`) arrive in `secrets`. Read them with `ctx.secrets.require("api_key")`. The platform stores them encrypted with AWS KMS and decrypts them only into the invocation. The SDK redacts them from logs, errors and output. They are never shown again after entry, and they are delivered with each invocation, not as environment variables.
- A missing required key fails the invocation with `CONFIG_MISSING` before your code runs.
- `auth.type: oauth2` makes the platform run the OAuth flow and inject the access token as the secret `oauth_access_token`.

During local development, the CLI and the test harnesses read non-secret values from `config.yaml` and secrets from `.env` in the project root. `.env` must be git-ignored; the templates already do this. Never hard-code credentials: the security checker blocks them.

## Connecting to another system

When your tool works in a business's own account on another system, say which one. This needs SDK 0.8.0 and `schema_version: "1.11"`, in quotes.

```yaml
schema_version: "1.11"
connects_to: {name: Freshdesk, website: "https://www.freshdesk.com"}
network:
  allow: ["*.freshdesk.com"]
configuration:
  required:
    - {key: freshdesk_domain, description: "Your Freshdesk address, for example acme.freshdesk.com"}
    - {key: freshdesk_api_key, description: "Freshdesk > Profile settings > View API key", secret: true}
auth: {type: api_key}
```

Before a business hires a Worker that uses your tool, it reads the system's name, its web addresses, what each action does there and the keys it needs. It types its own key, and its Owner approves the tool. You never see the key. Write each `description` so that someone who has never used an API can find the value.

To give the tool to your office Worker, name its actions in the Worker's role: see [Tools of your own](content.md#tools-of-your-own).

## Lifecycle

```
uploaded → validating → in_review → approved → published → deprecated
               └→ validation_failed    └→ changes_requested         (yanked: withdrawn everywhere)
```

1. **Build locally**: `tapaworker create`, `dev`, `test`, `package`.
2. **Publish**: `tapaworker publish` uploads the artifact; `id@version` can never change again.
3. **Validation**: the registry verifies the artifact, re-runs the manifest rules and the security scan in a sandbox, deploys the code as an isolated function and runs the platform conformance suite against it.
4. **Review**: one TapAworker reviewer (never the submitter) ticks every requested permission and approves it, or requests changes. The platform then **signs** exactly what was approved (a KMS key only it holds) and checks that signature before every deploy, so an artifact changed after approval never runs. Approved versions can be tried in TapAworker's own workspaces, in safe mode.
5. **Published**: the workspaces you opened it to can use it. For code, each workspace Owner approves its permissions and domains first.

Content (skills, policies, roles, voices, Workers) goes through the same states. Instead of the conformance suite, the platform runs its [quality tests or voice checks](content.md#quality-tests-evals), and nothing is deployed.

**Who can use it** is a separate choice. A new resource is private until you share it with a code or make it public: see [Portal, teams and access](teams-and-access.md#who-can-use-a-resource).

Details are in [`spec/lifecycle.md`](../spec/lifecycle.md) and the [publishing guide](publishing.md).

## Versioning

Resources use semver, and the registry enforces what each kind of bump may change:

| Bump | Allowed changes |
|---|---|
| Patch `1.2.3 → 1.2.4` | Bug fixes. No schema changes, no new permissions, no new required configuration. |
| Minor `1.2.x → 1.3.0` | Additive: new actions, new optional input fields, new output fields, new optional configuration |
| Major `1.x → 2.0.0` | Anything else: removed or renamed actions, stricter input, removed output fields, new required configuration, higher risk or side effects |

A published `id@version` is immutable. Workspaces install a range (default `^<major>.0.0`) and receive the newest compatible published version.

The specification, manifest format and protocols are versioned separately; see [`spec/versioning.md`](../spec/versioning.md).

## How a call flows

```
Worker ──▶ platform ──▶ check permissions, configuration, input ──▶ your action(input, ctx)
                                                                        │ ctx.fetch → allowlisted host
                                                                        │ ctx.crm / email / ... → platform gateway
Worker ◀── validated output, logs, usage ◀──────────────────────────────┘
```

In production, the runtime runs your code in isolation on AWS Lambda, with an egress allowlist and a time limit. Locally, the CLI starts the same runner as a subprocess and talks to it over stdin/stdout JSON. The runner is the same code in both places, which is why local tests are meaningful.
