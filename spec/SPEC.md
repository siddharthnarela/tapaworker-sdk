# TapAworker Resource Specification 1.12

This is the contract every TapAworker resource follows, whatever language it is written in. The TypeScript SDK, the Python SDK, the `tapaworker` CLI and the platform implement the same rules, so the platform never needs to know which language a resource uses.

| File | What it defines |
|---|---|
| [`manifest.schema.json`](manifest.schema.json) | The `tapaworker.resource.yaml` structure (JSON Schema 2020-12) |
| [`permissions.yaml`](permissions.yaml) | The fixed permission vocabulary |
| [`invoke-request.schema.json`](invoke-request.schema.json), [`invoke-response.schema.json`](invoke-response.schema.json) | The `tapaworker.invoke/1` protocol |
| [`describe.schema.json`](describe.schema.json) | The `tapaworker.describe/1` protocol |
| [`error-codes.yaml`](error-codes.yaml) | Invocation error codes and `details.reason` values |
| [`platform-gateway.schema.json`](platform-gateway.schema.json) | The platform gateway behind `ctx.knowledge`, `ctx.crm`, `ctx.email`, `ctx.calendar` and `ctx.resources` (section 3.4) |
| [`artifact.md`](artifact.md) | The `.tapaworker.tgz` package |
| [`lifecycle.md`](lifecycle.md) | Registry states, immutability, environments |
| [`registry-api.yaml`](registry-api.yaml) | The developer registry API (OpenAPI 3.1) the CLI uses to publish |
| [`versioning.md`](versioning.md) | Versioning of resources, the manifest format and the protocols |
| [`conformance/`](conformance/) | Fixtures every SDK and the CLI must pass |
| [`VERSION`](VERSION) | Version of this specification |

The keywords MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Concepts

- A **resource** is a capability that TapAworker **Workers** use: a tool, an integration, an AI skill, a workflow, a data connector or a knowledge processor, or content without code: a skill, a policy, a role, a voice or a complete Worker. Published resources live in **Silo**, TapAworker's global resource library.
- A resource exposes **actions**. An action takes a JSON input and returns a JSON output, both described by JSON Schema.
- A **workspace** is a client company (the tenant). A **department** sits inside a workspace. A workspace installs a resource, supplies its configuration and grants its permissions.
- The **runtime** runs resource code in isolation (AWS Lambda in production, a subprocess locally) and talks to it through the invocation protocol.

## 2. The manifest: `tapaworker.resource.yaml`

Every resource project has a `tapaworker.resource.yaml` at its root. It is YAML 1.2. JSON is valid YAML, so tools MAY also accept the same document as JSON.

Unknown top-level keys are an error, except keys starting with `x-` (extensions, which the platform ignores). Actions MAY also carry `x-` keys.

### 2.1 Identity

| Field | Required | Rules |
|---|---|---|
| `schema_version` | yes | `"1.0"` to `"1.12"` (a string). Use at least `"1.2"` when an action sets `background`, `"1.3"` for `results`, `"1.4"` for `evals`, `"1.5"` for a policy, `"1.6"` for a role, `"1.7"` for a voice, `"1.8"` for a packaged Worker, `"1.9"` for an action's `effect` or evals that check tool calls, `"1.10"` for a role's `lists`, `"1.11"` for `connects_to` and `"1.12"` for a role's `helpers`, `outcomes` or `channels`; otherwise they mean the same. |
| `id` | yes | `^[a-z][a-z0-9-]{2,62}$`. Globally unique in the registry. Never changes. |
| `name` | yes | 1-80 characters. Shown in the catalogue. |
| `description` | yes | 10-1000 characters. What it does and when a Worker should use it. |
| `version` | yes | Semver 2.0.0 (`1.4.0`, `2.0.0-beta.1`). Published versions are immutable. |
| `type` | yes | `tool`, `integration`, `skill`, `workflow`, `data_connector`, `knowledge_processor`, `policy`, `role`, `voice` or `worker` (section 2.7). |
| `author` | yes | `{name, email?, url?}`. |
| `license` | yes | SPDX expression (`Apache-2.0`, `MIT`) or `proprietary`. |

### 2.2 Runtime

```yaml
runtime:
  language: python        # python | typescript
  version: "3.12"         # python: "3.11" | "3.12" | "3.13"; typescript (Node.js): "20" | "22"
  entry: src/resource.py  # python: *.py; typescript: *.ts | *.mts | *.js | *.mjs
  export: resource        # optional; default "resource" (python) / "default" (typescript)
```

The entry module exports a Resource object built with the SDK. Required for every resource except content (a content-only skill, a policy, a role, a voice, a packaged Worker), which has no code and MUST NOT declare a runtime.

### 2.3 Actions

```yaml
actions:
  - id: get_forecast                 # ^[a-z][a-z0-9_]{0,63}$, unique in the resource
    name: Get forecast
    description: Returns the 3-day weather forecast for a city. Use when a caller asks about weather.
    input_schema: schemas/get_forecast.input.json   # path or inline JSON Schema 2020-12
    output_schema:                                   # inline example
      type: object
      properties: {summary: {type: string}}
      required: [summary]
    permissions: [internet.read]
    side_effects: read               # none | read | write | external
    idempotent: true
    risk: low                        # low | medium | high
    requires_approval: false
    timeout_seconds: 10              # optional; <= execution.timeout_seconds
    background: false                # optional (spec 1.2); true = a background job, tasks only, may run > 30 s
    examples:                        # optional
      - name: Mumbai
        input: {city: Mumbai}
```

- `input_schema` MUST describe an object (`type: object`). Schema paths are relative to the project root, end in `.json` and contain no `..`.
- `side_effects` is the strongest effect the action can have: `none` (pure computation), `read` (reads data), `write` (changes workspace data) or `external` (acts in the outside world: sends, posts, pays).
- `idempotent: true` means repeating a call with the same input has no extra effect. The platform only retries idempotent actions.
- `risk: high` actions MUST set `requires_approval: true`. A human then approves each call before it runs.
- `background: true` (spec 1.2) marks a long job: a report, a large import, a batch of lookups. The platform runs it as a background job in tasks only (it is never offered to a Worker during a live call or chat) and allows up to `timeout_seconds` (platform limit 900 s, and over 300 s needs spec 1.12; other actions get at most 30 s). A background action cannot be a workflow step or a workflow's `run`. If the platform restarts while a job runs, an `idempotent` background action is run again; any other one is reported as interrupted, so make long jobs idempotent where you can.
- `examples[].input` MUST validate against `input_schema`, and `examples[].output` (when given) against `output_schema`. The test harness executes the examples of actions whose `side_effects` is `none` and compares the outputs.

### 2.3b Evals (spec 1.4)

```yaml
evals:                               # at most 20; a content-only skill, a policy, a role or a packaged Worker needs at least 3 to be published
  - name: Restates the quote
    messages: ["Hi, I got your quote last week but haven't decided yet."]
    expect:
      reply_contains_any: ["quote", "price"]
      reply_not_contains: ["guarantee"]
  - name: One question at a time
    messages: ["What happens next?"]
    expect: {reply_contains: ["?"]}
```

- An eval is a short conversation (1-6 customer messages) and what the Worker's replies, all turns together, must show:
  `reply_contains` (every phrase), `reply_contains_any` (at least one), `reply_not_contains` (none). Matching is
  case-insensitive. At least one check per eval. Spec 1.9 adds `calls` (the Worker tries to use this action of the
  resource) and `does_not_call` (it uses none of these), section 2.3g.
- A published skill's instructions (`SKILL.md`) have these sections, in the platform's skill format: `## When to use`,
  `## Method`, `## Hard rules`, `## Output format`, `## Examples` (`tapaworker publish` checks it:
  `skill_sections_missing`).
- The platform runs them with a Worker that has the resource (for a skill: its instructions) on a sample business,
  with a real model, before review; a version whose evals fail is not approved. Write evals that test what the
  resource is for, and that a good Worker passes reliably.

### 2.3g Actions that act outside the company (spec 1.9)

```yaml
actions:
  - id: send_invite
    side_effects: external
    effect: sends                     # sends | books | writes | deletes | spends
    requires_approval: true           # required for effect: spends
evals:
  - name: Invites when asked
    messages: ["Please invite asha@example.com to Saturday's open day."]
    expect: {calls: send_invite}
  - name: Does not invite on a question
    messages: ["What time does the open day start?"]
    expect: {does_not_call: [send_invite]}
```

- `effect` says, in one word, what an action does outside the platform. Companies see it in plain words on the
  Worker's page and in each approval. `sends`, `books` and `spends` need `side_effects: external`; `writes` and
  `deletes` need `write` or `external`. An action with `side_effects: external` and no `effect` counts as `sends`.
- On the platform every action with `side_effects: external` asks a person before it runs, in calls and chats too.
  A company may let one such action run without asking for one Worker, up to a daily limit, but never one with
  `effect: deletes` or `effect: spends`.
- **Two tests per acting action.** Each action with `side_effects: external` needs an eval where the Worker should
  use it (`expect.calls: <action id>`) and one where it should not (`<action id>` in `expect.does_not_call`):
  `acting_tests_missing`. The registry needs them before it publishes a version.
- **Tests never act.** In evals, the Lab and the developer test area the action is not run: the platform answers as a
  person would have been asked and reports "would have sent ..." instead.

### 2.3c Policies (spec 1.5)

A `policy` is a rule a Worker follows, with no code. Policies **only restrict**: they can make a Worker say less or
do less, never more.

```yaml
schema_version: "1.5"
type: policy
permissions: []
policy:
  summary: Never promise a refund. Say that a colleague reviews refund requests and will reply.   # 20-1500 chars
  rules:                              # optional, at most 20
    - id: refunds_need_a_person       # ^[a-z][a-z0-9_]{1,62}$
      description: Starting a refund needs a person's approval.
      tools: [payments_refund]        # tool ids; ["*"] (default) = every tool
      when: {field: args.amount, op: gt, value: 1000}     # optional
      verdict: require_approval       # block | require_approval (never allow)
      reason: A colleague approves every refund over 1,000.
evals: [...]                          # at least 3 (section 2.3b)
```

- `summary` is added to the instructions of every Worker that has the policy. Write it as a rule, not as a skill.
- `rules` are checked before each tool call. Across all of a Worker's policies the most restrictive verdict wins, so a
  rule can only block a call or require a person's approval first.
- `when` conditions combine `all`, `any` and `not` (at most 10 items each) over facts the platform supplies: `args.<name>`
  (the tool call's arguments), `lead.dnc`, `lead.consent_valid`, `call.elapsed_seconds`, `call.booking_count`,
  `call.is_live_voice`, `call.confirmation_requested`, `call.last_lead_affirmative`, `unit.experimental`, and in tasks
  `task.kind` and `task.category`. Operators: `eq`, `ne`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `contains`,
  `exists`, `missing`, `truthy`, `falsy`. Regular expressions are not available. A fact that is not there never
  matches a positive comparison.
- A policy has no `runtime`, `actions`, `network` or permissions. The platform runs its evals with a Worker that has
  the policy before review, and reviewers check that it only restricts.

### 2.3d Roles (spec 1.6)

A `role` is a job a Worker does. It is built on one of the platform's **base roles** and keeps everything that keeps
customers safe: the base's channels, its safety tools (opt-out, handing over to a person, ending a conversation) and
its required policies. The role adds its own title, duties and direction, and can add skills, policies and low-risk
tools.

```yaml
schema_version: "1.6"
type: role
permissions: []
role:
  base: email_followup_assistant     # a base the platform accepts (listed below)
  title: clinic follow-up assistant  # 3-80 chars; the Worker introduces itself with it
  direction: outbound                # optional; must fit the base (a base that does both allows any)
  duties:                            # 2-15; the platform matches jobs to roles on these
    - Follow up with patients who asked about a treatment
    - Offer to book a consultation
  skills: [polite-follow-up]         # optional, at most 10 each: built-in or published ids
  policies: [no-refund-promises]
  tools: [kb_search]                 # only research, drafting, analysis or internal-note tools
  kpis: [consultations booked]
  voice: warm-receptionist-voice     # optional (spec 1.7): the voice its phone Workers use
evals: [...]                         # at least 3 (section 2.3b)
```

- Every id in `skills`, `policies` and `tools` must be built in or published when the role is approved. A tool added
  this way can't send messages, call, pay or change other systems: those come with the base's channels and
  integrations, or with a packaged Worker.
- Duties describe the job; they are goals, not enforced rules. Anything the Worker must never do ("never give
  medical advice") belongs in a policy, and in an eval that checks it.
- The platform runs the role's evals with a Worker built from it (the base plus what the role adds) before review.
- Bases the platform accepts today: `email_followup_assistant` (written follow-up), `outbound_appointment_setter`
  (phone, books appointments), `growth_executive` (phone and email), and for office tasks
  (they work on tasks the business's team gives them and never call or chat with customers): `advertising_specialist`,
  `content_creator`, `data_analyst`, `finance_assistant`, `hr_assistant`, `market_research_analyst`,
  `marketing_strategist`, `operations_coordinator`, `recruitment_specialist` (it compares applications with job
  criteria; a person decides about every candidate) and `software_engineer` (it works on the business's code and hands
  back pull requests; it never merges or deploys). Office Workers can also keep lists of records (section 2.3h).

### 2.3e Voices (spec 1.7)

A `voice` is how phone Workers sound. It names an ElevenLabs voice and tunes it for live calls.

```yaml
schema_version: "1.7"
type: voice
permissions: []
voice:
  provider: elevenlabs
  voice_id: EXAVITQu4vr4xnSDxMaL      # an ElevenLabs default voice, or a Voice Library voice
  model: eleven_flash_v2_5            # eleven_flash_v2_5 (default) or eleven_turbo_v2_5: fast enough for calls
  languages: [en, hi]                 # ISO 639-1; the first is the default
  settings: {stability: 0.6, similarity_boost: 0.8, style: 0.05, speed: 0.98, use_speaker_boost: true}
  samples:                            # 1-5 lines the platform reads aloud for the reviewer
    - "Hello! You've reached Brightside Dental. How can I help you today?"
```

- **Only ElevenLabs default voices and Voice Library voices are accepted.** A voice cloned from a person's recordings
  for this resource is refused, and so are ElevenLabs' "famous" voices and library voices being withdrawn. The
  platform checks this with ElevenLabs before review.
- No evals: instead the platform reads each sample aloud with the voice and checks that the first audio arrives
  quickly enough for a live call.
- A role can name the voice its phone Workers use: `role.voice` (spec 1.7).

### 2.3f Packaged Workers (spec 1.8)

A `worker` is a complete Worker in one package: a role (section 2.3d) plus the skills, policies and voice it brings
along. It is reviewed, tested and published as one. Each bundled part becomes a resource named `<worker>__<part>`
(for example `clinic_helper__treatment_follow_up`) that follows the Worker: publishing, deprecating or yanking the
Worker does the same to its parts.

```yaml
schema_version: "1.8"
type: worker
permissions: []
worker:
  pitch: Follows up with every patient who asked about a treatment and books a consultation.   # 20-500 chars
  role: {base: email_followup_assistant, title: clinic follow-up assistant, duties: [...]}  # as section 2.3d
  skills:                              # at most 5; instructions in docs/, in the platform's skill format
    - {id: treatment_follow_up, name: Treatment follow-up, description: ..., instructions: TREATMENT_FOLLOW_UP.md}
  policies:                            # at most 5; as section 2.3c
    - {id: no_clinical_advice, name: No clinical advice, summary: ..., rules: [...]}
  voice: {id: warm_voice, name: Warm clinic voice, provider: elevenlabs, voice_id: ..., languages: [en]}  # optional
evals: [...]                           # at least 3, for the whole Worker (section 2.3b)
```

- Part ids (`^[a-z][a-z0-9_]{1,30}$`) are unique within the Worker (`duplicate_part_id`). Bundled skills and policies
  are added to the role. A bundled voice becomes the role's voice, so `role.voice` is then not allowed
  (`worker_voice_conflict`). The role may still add built-in or published ids.
- The platform runs the evals with a Worker built from the package, and voice checks for a bundled voice, before
  review. Businesses can then hire the Worker from the catalogue.

### 2.3h Lists a Worker keeps (spec 1.10)

A role on an office-task base (`role.lists`, or `worker.role.lists` in a packaged Worker) can bring up to 3 lists of
records it keeps for a business, for example site visits, orders or candidates.

```yaml
schema_version: "1.10"               # in quotes: 1.10 without them is the number 1.1
role:
  base: operations_coordinator
  # title, duties, ...
  lists:
    - id: site_visits                # never changes: a later version updates the list with this id
      name: Site visits              # what the business sees
      item: visit                    # one record, in words
      description: Every visit a buyer asked for, from the request to the decision.
      hiring: false                  # true: the list is about people applying for work
      fields:                        # 1-40; the first one is the record's name (type text)
        - {key: buyer, label: Buyer}
        - {key: budget, label: Budget, type: money, currency: INR}
        - {key: home, label: Type of home, type: choice, options: [2 BHK, 3 BHK]}
        - {key: visit_on, label: Visit date, type: date}
      stages:                        # 0-12, in order; none: no board
        - {key: asked, label: Asked}
        - {key: offer, label: Offer, person_decides: true}
```

- Field types: `text` (default), `long_text`, `number`, `money`, `date`, `yes_no`, `choice`, `email`, `phone`, `link`
  and `file`.
- Hiring the Worker creates its lists in the business's **Records** and lets this Worker read and change them. If the
  business already has a list with that name, the new one gets a number after it. The business owns the lists: it can
  change them, take the Worker's access away, and it keeps them when the Worker leaves.
- The Worker finds, adds, changes and moves records by itself. Deleting a record, and moving one into or out of a stage
  with `person_decides: true`, waits for a person's approval.
- **Later versions only add.** When a business updates the Worker, new lists, fields, choices and stages are added to its Records.
  Removing a list, field, choice or stage, or changing a field's type, needs a new major version (`breaking_change_requires_major`); a business that already has the list keeps all of it.
- A list about job applicants (`hiring: true`, or an id, name or item that says candidate, applicant, hiring or
  recruitment) may not have a field for age, gender, religion, caste, race, marital status, disability, date of birth or
  similar (`list_protected_field`).
- Evals run without a business's records, so check what the Worker says, not what is in a list.

### 2.3i Helpers (spec 1.12)

```yaml
schema_version: "1.12"               # in quotes
role:
  base: market_research_analyst
  # title, duties, ...
  helpers: true                      # default false
```

- Office-task bases only (`helpers_office_only` at the registry). In a packaged Worker it is `worker.role.helpers`.
- With `helpers: true`, the Worker may split a bigger task over temporary helpers: up to 5 at the same time and 20 per
  task. They end with the task and can't start helpers of their own.
- A helper reads, researches, analyses and drafts, also on the Worker's computer if the business switched one on. It
  can't send, save, change, book or spend, and never asks a person. The Worker checks its report and acts itself.
- Helpers share the task's budget and time; there is no extra fee. The business sees the setting before hiring, can
  switch helpers off, and sees what each one did.
- Evals run without helpers: they test one reply, not a whole task.

### 2.3j Outcomes (spec 1.12)

```yaml
schema_version: "1.12"               # in quotes
role:
  base: recruitment_specialist
  # title, duties, lists, ...
  outcomes:                          # 1 to 5
    - {name: Candidates shortlisted, counts: stage, list: candidates, stage: shortlist}
    - {name: Interviews booked, counts: meeting}
```

The results a Worker is hired for, named for the job. The platform counts them; a developer can't count in a way of their own.

| `counts` | One result is | Bases |
|---|---|---|
| `task` | a task that passed the platform's checks | office |
| `approved` | an action a person approved and that was really done | all |
| `reply` | a person's answer to the Worker's email; automatic answers don't count | all |
| `meeting` | an appointment or meeting it booked that isn't cancelled | all |
| `stage` | a record it moved to a stage; each record once per stage | office |
| `pull_request` | a pull request it opened | `software_engineer` |
| `tests_passed` | an accepted task whose last test run passed | `software_engineer` |

- `list` and `stage` go with `counts: stage` only. `list` is one of the role's own `lists`; without it, moves in every list
  and connected system count. `stage` is the key of one of that list's stages; without it, every stage counts.
- Two outcomes can't have the same name or count exactly the same (`outcome_invalid`). A kind that the base can't bring is
  refused by the registry (`outcome_base`).
- A result is only what the platform recorded, never what the Worker says. The business reads the outcomes before
  hiring, and sees them first on the Worker's results page, by week and month.
- You see totals for all businesses together, and only when at least 5 use the Worker.
- In a packaged Worker it is `worker.role.outcomes`.

### 2.3k Channels (spec 1.12)

```yaml
schema_version: "1.12"               # in quotes
role:
  base: marketing_strategist
  # title, duties, ...
  channels: [whatsapp, texts, linkedin]   # 1 to 3; default none
```

Where the Worker can write to people for a business, besides email.

| Channel | What the Worker can do | Who sends |
|---|---|---|
| `whatsapp` | write first on WhatsApp, with templates Meta approved for the business | the Worker, by the business's rules |
| `texts` | send text messages (SMS), with the business's approved templates | the Worker, by the business's rules |
| `linkedin` | write posts, comments, invitations, messages and InMails as drafts | always a person; the Worker never opens LinkedIn |

- Office-task bases only (`channels_office_only` at the registry). In a packaged Worker it is `worker.role.channels`.
- It is what the Worker can do, not a permission. The business reads it before hiring, connects its own account, and chooses
  the Worker for the channel. Until then the Worker has no tool for it, so it must also do its job without.
- The platform keeps the rules: a person approves the first message to everybody new, only people who agreed get one,
  "stop" is respected, and there is a limit a day. A Worker can't change or avoid them.
- The WhatsApp and text message providers bill the business directly. LinkedIn drafts have no extra fee.
- Slack and Microsoft Teams need no setting: a business's people give jobs to its Workers there.
- Evals run without channels: they test one reply and send nothing.

### 2.3a Result types (spec 1.3)

```yaml
results:                             # optional, at most 10
  - id: lead_list                    # ^[a-z][a-z0-9_]{0,63}$, unique in the resource
    name: Lead list
    description: Qualified leads with contact details and why each one fits. Use for prospecting tasks.
    schema:                          # inline JSON Schema 2020-12, type: object
      type: object
      properties:
        leads:
          type: array
          items:
            type: object
            properties: {name: {type: string}, company: {type: string}, email: {type: string}, why: {type: string}}
            required: [name, company, why]
      required: [leads]
    examples:                        # optional, at most 5; each must validate against schema
      - {leads: [{name: Asha Rao, company: Glow Salon, why: Opened a second branch in November}]}
```

- A result type is a kind of deliverable a resource defines, for example the lead list a prospecting tool's users want. It has no code and needs no permissions.
- Where the resource is approved, the platform's Manager may ask a Worker for it as a task's deliverable; the Worker's hand-in must validate against `schema` and is checked like the built-in result types.
- `schema` is written inline (no file path) and must describe an object. Keep it small and specific: required fields are what make a hand-in checkable.

### 2.4 Permissions and network

```yaml
permissions: [internet.read]       # exactly the union of the actions' permissions
network:
  allow: [api.open-meteo.com, "*.example.com"]
```

- Permission names come from [`permissions.yaml`](permissions.yaml). Each entry has a `risk`, an `effect` and an `implies` list (for example `crm.write` implies `crm.read`).
- There is **no internet access by default**. Any `internet.*` permission requires a non-empty `network.allow`. Hosts are exact names (`api.example.com`) or carry one leading wildcard label (`*.example.com` matches `a.example.com` and `a.b.example.com`, but not `example.com`). IP addresses, ports, schemes and a bare `*` are not allowed.
- `internet.read` allows `GET`, `HEAD` and `OPTIONS`. Other methods need `internet.write`.
- The SDKs enforce the allowlist and the permissions locally (`ctx.fetch`), so a violation fails in local tests just as it does on the platform: the error is `PERMISSION_DENIED`, and no request is sent.
- Inside an action, the effective permissions are the **granted** permissions intersected with the permissions **that action declares** (both with `implies` expanded). An action cannot use a permission that only another action declares.
- Connections other than HTTP(S), such as database drivers, are not mediated by the SDK. The platform enforces egress for them at the network layer. For `database.*`, the platform allows the host of the connection string the workspace configured.
- **On the platform**, code runs in an isolated function with no direct internet access and no DNS. Its only way out is the platform's egress proxy, which the runtime sets per invocation through the standard proxy variables (`HTTPS_PROXY`; in Node.js a global proxy dispatcher, so `fetch` uses it). The proxy allows `CONNECT` to port 443 only, only to the hosts in `network.allow` (same wildcard rules), and never to private, loopback, link-local or cloud-metadata addresses; it resolves names itself and connects to the address it resolved. Plain HTTP, other ports and raw sockets fail. `ctx.fetch` in both SDKs honours the proxy; other HTTP clients work only if they honour `HTTPS_PROXY`.
- **Platform-mediated permissions.** `knowledge.*`, `crm.*`, `email.send` and `calendar.*` are not network permissions: the action uses them through `ctx.knowledge`, `ctx.crm`, `ctx.email` and `ctx.calendar`, which call the platform gateway (section 3.4). They need no `network.allow` entry. The workspace's own connections (its CRM, its calendar, TapAworker's mail sender) do the work; the resource never sees their credentials.
- **Supported permissions in this registry release.** Code resources published through the registry may declare `internet.read`, `internet.write`, `knowledge.read`, `knowledge.write`, `crm.read`, `crm.write`, `email.send`, `calendar.read` and `calendar.write` (`registry: supported` in [`permissions.yaml`](permissions.yaml)). The others (`files.*`, `sheets.*`, `messaging.send`, `payments.*`, `database.*`, `workspace.*`) are valid in the manifest and work in local tests, but the registry refuses them with `permission_not_supported_yet` until the platform mediates them. `dependencies.resources` is supported (section 2.6). Content-only skills are published through the registry from spec 1.4, policies from spec 1.5 (section 2.3c) and roles from spec 1.6 (section 2.3d), voices from spec 1.7 (section 2.3e, no evals), and packaged Workers from spec 1.8 (section 2.3f): they need at least 3 `evals` (section 2.3b), which the platform runs before review. Other content-only resources are not published through the registry yet.
- **Limits.** Counted permissions have default per-install limits:

  | Permission | Counted | Per call | Per day |
  |---|---|---|---|
  | `email.send` | recipients (`to` + `cc`) | 20 | 200 |
  | `crm.write` | records (each upserted contact, each note) | 50 | 500 |

  A call over a limit is refused with `PERMISSION_DENIED` and `details {reason: "approval_required", permission, window: "call" \| "day", limit, requested}`; nothing is sent. When the resource runs inside a task, the platform asks the workspace Owner to approve (the request expires after 72 hours, which counts as a refusal); an approved re-run is allowed up to 500 recipients or records per call. In calls and chats there is nobody to ask, so the refusal stands. One invocation may make at most 100 gateway calls (`RATE_LIMITED`, `reason: too_many_calls`). Design actions so a re-run is harmless: the SDK sends an `Idempotency-Key` with every gateway call (section 3.4), so writes that already succeeded are not repeated.
- **Safe mode.** A version that is `approved` but not yet `published` runs in TapAworker's own workspaces only (see [`lifecycle.md`](lifecycle.md)). There, email to addresses outside `@tapaworker.in` is captured instead of sent (counted in `data.captured`), and CRM and calendar calls use TapAworker's test connections, never a client's data. Published versions run normally.

#### The system a resource connects to (spec 1.11)

A resource that works in a business's own account on another system SHOULD say which one:

```yaml
schema_version: "1.11"
connects_to: {name: Freshdesk, website: "https://www.freshdesk.com"}
network: {allow: ["*.freshdesk.com"]}
```

- `name` (2-60 characters) is the system's own name; `website` is its public `https://` website.
- Only a resource with code may set it, and `network.allow` must name the system's web addresses (rule `connects_to_invalid`).
- Before a business hires a Worker that uses the resource, the platform shows it the system's name and website, the web
  addresses in `network.allow`, what each action does there (`effect`) and the keys in `configuration`. The business
  enters its own key, and its Owner approves the resource before anything runs.
- It changes nothing at run time: `network.allow` and the permissions still decide what the code can reach.

### 2.5 Configuration and auth

```yaml
configuration:
  required:
    - {key: api_key, description: "API key from Settings > API", secret: true}
  optional:
    - {key: units, description: "metric or imperial", default: metric}
auth:
  type: api_key            # none | api_key | oauth2 | basic
```

- `key` matches `^[A-Za-z][A-Za-z0-9_]{0,63}$` and is unique across `required` and `optional`.
- Secret values (`secret: true`) arrive in the request's `secrets`; others arrive in `config`. Secrets MUST NOT have a `default`.
- If a required key is missing, the invocation fails with `CONFIG_MISSING` before the action runs.
- `auth.type: api_key` or `basic` needs at least one required secret entry (rule `auth_secret_missing`).
- `auth.type: oauth2` needs `auth.oauth2 {provider, scopes[], authorize_url?, token_url?}` (the URLs are required when `provider: custom`). The platform runs the OAuth flow, refreshes tokens and injects the current access token as the secret `oauth_access_token`. Do not declare it in `configuration`. The TapAworker registry currently accepts the providers `google`, `microsoft`, `hubspot`, `salesforce` and `slack` (at most 20 scopes); the workspace connects the account under Integrations, and an invocation without that sign-in, or without the declared scopes, fails with `CONFIG_MISSING` before the action runs.

**Local development.** Local tools (the CLI and the test harnesses) read non-secret values from `config.yaml` and secrets from `.env` in the project root, then fall back to process environment variables with the same names. Templates ship `config.example.yaml` and `.env.example`. `.env` MUST be git-ignored.

### 2.6 Dependencies, execution, tests, docs, metadata

```yaml
dependencies:
  file: requirements.txt         # requirements.txt | pyproject.toml (python), package.json (typescript)
  resources:                     # registry resources this one invokes (ctx.resources.invoke, workflow steps)
    - {id: crm-lookup, version: "^1.2.0"}
execution:
  timeout_seconds: 30            # 1-900, default 30; over 300 needs spec 1.12
  memory_mb: 256                 # 128-3008, default 256
  retries: {max: 2, backoff: exponential}   # max 0-5 (default 0); none | fixed | exponential
tests: {directory: tests}        # default tests
docs: {readme: README.md}        # default README.md
metadata:
  categories: [weather]
  tags: [forecast, weather]
  homepage: https://example.com
  repository: https://github.com/example/weather
  icon: assets/icon.svg
```

Version ranges use an npm-style subset: `1.2.3`, `=1.2.3`, `^1.2.3`, `~1.2.3`, `>=1.0.0 <2.0.0`, `1.x`, `1.2.x`, `*`, and alternatives joined with `||`.

**Resource dependencies.** Any resource type (not only workflows) may call another registry resource with `ctx.resources.invoke("<id>", action, input)`; the id MUST be listed in `dependencies.resources`. The SDK sends the declared `"<id>@<range>"` as the reference (a different range in the call is ignored) and refuses an undeclared id locally (`PERMISSION_DENIED`, `reason: dependency_not_declared`). On the platform:

- Installing a resource also installs its dependencies in the same workspace, on one combined approval card. The platform resolves the highest installed version that satisfies the range.
- The dependency runs with **its own** granted permissions and limits, never the caller's. Its cost is charged to the same task.
- A call chain is at most 3 deep (a tool call is depth 1; `reason: max_depth`) and may not revisit a resource (`reason: cycle`).
- A dependency that is not installed or whose version is yanked fails with `NOT_FOUND` (`reason: dependency_not_installed` / `yanked`).
- Its output is untrusted data, like any resource output.

### 2.7 Per-type rules

| Type | Purpose | Extra rules |
|---|---|---|
| `tool` | A focused capability (calculate, look up, transform) | none |
| `integration` | Connects a third-party service (CRM, calendar, email) | usually declares `auth` |
| `skill` | Know-how a Worker follows, optionally with actions | MAY be content-only: `instructions: SKILL.md`, no `actions`, no `runtime` |
| `workflow` | A sequence of steps over local actions and other resources | `steps` required; an action with id `run` is required |
| `data_connector` | Reads or syncs records from a data source | conventional action ids: `list`, `get`, `search`, `sync` (not enforced) |
| `knowledge_processor` | Turns documents into chunks, facts or metadata for the knowledge base | `accepts` and `produces` required; an action with id `process` is required |
| `policy` | A rule a Worker follows; only restricts (spec 1.5) | `policy` required; no `runtime`, no `actions` (section 2.3c) |
| `role` | A job a Worker does, built on a base role (spec 1.6) | `role` required; no `runtime`, no `actions` (section 2.3d) |
| `voice` | How phone Workers sound (spec 1.7) | `voice` required; no `runtime`, no `actions` (section 2.3e) |
| `worker` | A complete Worker with its parts (spec 1.8) | `worker` required; no `runtime`, no `actions` (section 2.3f) |

`instructions`, `steps`, `accepts`/`produces`, `policy`, `role`, `voice` and `worker` are only allowed on their own type.

#### Workflows

```yaml
type: workflow
actions:
  - id: run
    # input_schema describes the workflow input; output_schema the final output
    ...
  - id: normalise_lead          # a local helper action, also invocable directly
    ...
steps:
  - id: normalise
    uses: action:normalise_lead
    with: {name: "{{ input.name }}", phone: "{{ input.phone }}"}
  - id: lookup
    uses: crm-lookup@^1.2.0#find_contact      # resource-id@range#action, id declared in dependencies.resources
    with: {phone: "{{ steps.normalise.output.phone }}"}
    on_error: continue                        # fail (default) | continue | retry
  - id: greet
    uses: action:compose_greeting
    when: steps.lookup.output.found == true
    with: {first_name: "{{ steps.lookup.output.first_name }}"}
```

Invoking `run` executes the steps in order. The SDK runs `action:` steps in process. It runs `resource@range#action` steps through `ctx.resources.invoke(...)`, which the platform provides; locally, the test harness provides mocks.

- **Templates in `with`.** `{{ input.<path> }}`, `{{ steps.<id>.output.<path> }}` and `{{ config.<key> }}`. A string that is exactly one template is replaced by the referenced value with its JSON type kept. Otherwise the referenced values are interpolated as text. A missing path resolves to `null`. Secrets are not addressable.
- **`when`.** The grammar is `[!]<operand>` or `<operand> <op> <operand>`, where `op` is one of `== != > >= < <=` and an operand is a reference (`input.x`, `steps.<id>.output.x`, `steps.<id>.status`, `config.k`) or a JSON literal (`true`, `false`, `null`, a number, or a `"string"`). A bare reference is tested for truthiness. Nothing is evaluated as code.
- **`steps.<id>.status`** is `ok`, `error` or `skipped`.
- **`on_error`.** `fail` stops the workflow with the step's error. `continue` records the error and goes on. `retry` retries the step using `execution.retries`, then fails.
- **Output.** The output of `run` is the output of the last step whose status is `ok`. It is validated against `run`'s `output_schema`.
- **Registry rules (this release).** The platform runs published workflows itself, step after step, with no loops and no branches. The registry therefore refuses a workflow that uses `when` (`workflow_branch_not_supported`) or `on_error: retry` (`workflow_retry_not_supported`); `on_error: fail` and `continue` are supported. Both stay valid in the manifest and in local runs, and `tapaworker publish` warns about them before uploading. Each `action:` step runs the resource's own action with that action's permissions; each `<id>@<range>#<action>` step is a dependency call (above). Templates follow [`conformance/workflow/templates.json`](conformance/workflow/templates.json), which every implementation (both SDKs and the platform) MUST pass.

#### Knowledge processors

```yaml
type: knowledge_processor
accepts: [text/plain, text/markdown, "text/*"]
produces: [chunks, metadata]
```

The `process` action SHOULD use the standard schemas:

- Input: `{document: {content: string, encoding?: "utf-8"|"base64", mime_type: string, source_uri?: string, title?: string, metadata?: object}, options?: object}`
- Output: `{chunks?: [{id, text, index, start?, end?, metadata?}], facts?: [{subject, predicate, object, confidence?, source_chunk_id?}], metadata?: object}`

A document whose `mime_type` is not matched by `accepts` fails with `INVALID_INPUT`.

### 2.8 Semantic rules

The schema checks structure. After the schema passes, every validator MUST also check the rules below and report them with these codes. Validators report the **code**, a JSON-pointer **path** and a message. The conformance fixtures assert the code.

| Code | Rule |
|---|---|
| `unsupported_schema_version` | `schema_version` is missing, not a string, or not supported by this validator (checked before the schema) |
| `schema_violation` | The document fails `manifest.schema.json` |
| `duplicate_action_id` | Two actions share an `id` |
| `duplicate_step_id` | Two workflow steps share an `id` |
| `duplicate_config_key` | A configuration `key` appears twice across `required` and `optional` |
| `unknown_permission` | A permission is not in `permissions.yaml` |
| `permissions_mismatch` | Top-level `permissions` is not exactly the union of the actions' permissions (for a content-only skill it MUST be empty) |
| `network_allow_required` | An `internet.*` permission is declared but `network.allow` is empty or missing |
| `side_effects_understated` | An action's `side_effects` is weaker than the strongest `effect` of its permissions (order none < read < write < external) |
| `approval_required` | An action with `risk: high`, or (spec 1.9) with `effect: spends`, does not set `requires_approval: true` |
| `action_timeout_exceeds_execution` | An action's `timeout_seconds` exceeds `execution.timeout_seconds` (default 30) |
| `schema_version_too_low` | The manifest uses a field newer than its `schema_version` (for example `background` needs `"1.2"`) |
| `background_not_allowed` | A workflow's action sets `background: true` |
| `evals_missing` (warning) | A content-only skill, policy, role or packaged Worker has fewer than 3 `evals` (the registry needs 3 to publish it) |
| `duplicate_part_id` | Two parts bundled in a packaged Worker share an `id` |
| `worker_voice_conflict` | A packaged Worker bundles a voice and also sets `role.voice` |
| `duplicate_result_id` | Two result types share an `id` |
| `result_schema_not_object` | A result type's `schema` does not have `type: object` |
| `input_schema_not_object` | An inline `input_schema` does not have `type: object` |
| `invalid_json_schema` | An inline schema is not a valid JSON Schema 2020-12 document |
| `workflow_run_action_missing` | A workflow has no action with id `run` |
| `unknown_step_action` | A step uses `action:<id>` that is not an action of this resource |
| `undeclared_dependency` | A step uses `<resource-id>@...` whose id is not in `dependencies.resources` |
| `knowledge_process_action_missing` | A knowledge processor has no action with id `process` |
| `auth_secret_missing` | `auth.type` is `api_key` or `basic` but no required configuration entry is secret |
| `dependency_file_mismatch` | `dependencies.file` does not suit `runtime.language` |
| `effect_mismatch` | Spec 1.9: an action's `effect` does not suit its `side_effects` (`sends`, `books` and `spends` need `external`; `writes` and `deletes` need `write` or `external`) |
| `unknown_action` | Spec 1.9: an eval's `expect.calls` or `expect.does_not_call` names an action this resource does not have |
| `acting_tests_missing` | Spec 1.9: an action with `side_effects: external` lacks its 2 evals: one with `expect.calls: <id>` and one with `<id>` in `expect.does_not_call` (a warning below `"1.9"`; the registry needs them to publish) |
| `list_invalid` | Spec 1.10: a list's first field is not text, two fields or stages share a key or label, a choice field has no options, a key is reserved, or options / currency are on the wrong field type |
| `outcome_invalid` | Spec 1.12: an outcome repeats another one's name or count, has a `list` or `stage` without `counts: stage`, or names a list or stage the role doesn't have |
| `duplicate_list_id` | Spec 1.10: two lists have the same id or name |
| `list_protected_field` | Spec 1.10: a list about job applicants has a field for age, gender, religion, caste, marital status or similar |
| `connects_to_invalid` | Spec 1.11: `connects_to` on a resource without code, or without the system's web addresses in `network.allow` |
| `effect_missing` (warning) | Spec 1.9: an action with `side_effects: external` sets no `effect` (it counts as `sends`) |
| `file_not_found` | *Project mode only.* A referenced file is missing: schema paths, `instructions`, `runtime.entry`, `docs.readme`, `dependencies.file` (path-based schemas get the object and JSON Schema checks too) |

Validators MAY also emit **warnings**, which never fail validation. Examples: an action whose `risk` is lower than one of its permissions' risk, a missing `examples` list, a missing tests directory, or an action that may run longer than 30 seconds without `background: true` (`long_action_not_background`).

## 3. Invocation protocol: `tapaworker.invoke/1`

Requests and responses are JSON documents (UTF-8). See the schemas for every field.

```json
{
  "protocol": "tapaworker.invoke/1",
  "invocation_id": "inv_01HX9",
  "resource": {"id": "weather-tool", "version": "1.0.0"},
  "action": "get_forecast",
  "input": {"city": "Mumbai"},
  "context": {
    "workspace_id": "ws_acme", "department_id": "dep_sales", "worker_id": "wkr_42",
    "unit_id": null, "task_id": "task_9", "call_id": null, "objective_id": null,
    "permissions": ["internet.read"], "locale": "en-IN", "timezone": "Asia/Kolkata",
    "deadline_ms": 1767225600000, "trace_id": "tr_abc", "env": "prod"
  },
  "config": {"units": "metric"},
  "secrets": {"api_key": "..."}
}
```

```json
{
  "protocol": "tapaworker.invoke/1",
  "invocation_id": "inv_01HX9",
  "status": "ok",
  "output": {"summary": "Warm and humid, 31°C"},
  "logs": [{"level": "info", "message": "forecast fetched", "at": "2026-12-01T10:00:00.120Z", "fields": {"city": "Mumbai"}}],
  "metrics": {"duration_ms": 182.4},
  "usage": {"external_calls": 1}
}
```

An error response has `status: "error"` and `error {code, message, retryable, details?}` instead of `output`. The codes are in [`error-codes.yaml`](error-codes.yaml).

### 3.1 Processing order

Runners MUST check a request in this order and stop at the first failure, so that every SDK returns the same code for the same request:

1. Parse the JSON. If it fails: `INVALID_INPUT` (`invocation_id` becomes `"unknown"` when it cannot be read).
2. Validate `protocol` and the request schema: `INVALID_INPUT`.
3. Check that `resource.id` equals the manifest id: `NOT_FOUND`. A version mismatch is only a warning log.
4. Check that the action exists: `NOT_FOUND`.
5. Check that every action permission is granted (after expanding `implies`): `PERMISSION_DENIED`.
6. Check that every required configuration key is present (`config` for non-secret keys, `secrets` for secret keys; empty strings count as missing): `CONFIG_MISSING`.
7. Validate `input` against `input_schema`: `INVALID_INPUT`, with `details.errors` (a list of `{path, message}`). As JSON Schema 2020-12 specifies, `format` is an annotation only and is not checked. Schema `default`s are not injected into the input; handlers (or Pydantic models) apply their own defaults.
8. Check the deadline. If `deadline_ms` has already passed: `TIMEOUT`.
9. Run the handler with a timeout of `min(action.timeout_seconds ?? execution.timeout_seconds, deadline_ms - now)`. If it runs over: `TIMEOUT`.
10. Validate the output against `output_schema`: `INVALID_OUTPUT`.

Errors raised by the handler map to their codes. Any other exception is `INTERNAL`, and its message is generic (the exception type and the redacted message go to `details` only in `env: local`).

### 3.2 Security rules

- **Resource output is untrusted data.** The platform passes it to Workers as data, never as instructions or prompts to follow.
- **Secrets are never echoed.** SDKs MUST replace every occurrence of every secret value (4 characters or longer) with `[REDACTED]` in logs, error messages, error details and string values of the output.
- Secrets MUST NOT be written to stdout or stderr unredacted, and MUST NOT appear in `describe` output.
- `ctx.fetch` MUST refuse a host that is not in `network.allow` (after resolving redirects: every hop is checked), any URL that is not `https` (`http` is allowed only for `localhost` when `env` is `local`), and any method the granted `internet.*` permissions do not allow.
- The platform MAY enforce network policy at the infrastructure level as well. SDK enforcement exists so that violations show up in local tests.

### 3.3 The action context

Both SDKs give handlers an `ActionContext` with the same capabilities (names follow each language's conventions):

| Capability | Behaviour |
|---|---|
| `workspace_id`, `department_id`, `worker_id`, `unit_id`, `task_id`, `call_id`, `objective_id`, `locale`, `timezone`, `trace_id`, `env`, `invocation_id` | from the request |
| `permissions` | granted permissions, with implied ones expanded; `has(permission)` |
| `deadline` / `remaining_ms()` | time left before the effective timeout |
| `config.get(key, default)` / `config.require(key)` | non-secret configuration (defaults applied); `require` raises `CONFIG_MISSING` |
| `secrets.get(key)` / `secrets.require(key)` | secret values; registered for redaction |
| `logger.debug/info/warn/error(message, **fields)` | structured logs, returned in `logs` and mirrored to stderr |
| `fetch(method, url, ...)` | HTTP client that enforces the network allowlist and `internet.*` permissions, adds `x-tapaworker-trace-id`, counts `usage.external_calls`. Connection failures raise `UPSTREAM_ERROR` and timeouts `TIMEOUT`. With `raise_for_status` (the default) it also maps HTTP 401/403 to `UNAUTHORIZED`, 404 to `NOT_FOUND`, 429 to `RATE_LIMITED`, 5xx to `UPSTREAM_ERROR` (retryable) and other 4xx to `UPSTREAM_ERROR` (not retryable) |
| `knowledge.search(query, limit, filters)` | needs `knowledge.read`; gateway op `knowledge/search`; returns the hits |
| `knowledge.add_document(title, text, mime?, source_ref?)` / `knowledge.delete_document(document_id)` | need `knowledge.write`; ops `knowledge/documents` and `knowledge/documents/delete` (only documents this install added can be deleted) |
| `crm.contacts.search({email \| phone \| query, limit})` / `crm.contacts.get(id)` | need `crm.read`; ops `crm/contacts/search` (returns the contacts) and `crm/contacts/get` (returns the contact) |
| `crm.contacts.upsert(records)` / `crm.notes.create(contact_id, body)` | need `crm.write`; ops `crm/contacts/upsert` and `crm/notes`; counted against the `crm.write` limits |
| `email.send(to, subject, text, cc?, html?, reply_to?)` | needs `email.send`; op `email/send`; one email per recipient; counted against the `email.send` limits |
| `calendar.availability(start_date, end_date, time_zone?)` | needs `calendar.read`; op `calendar/availability`; returns the free slot start times |
| `calendar.bookings.create(start, attendee, notes?)` / `calendar.bookings.cancel(uid, reason?)` | need `calendar.write`; ops `calendar/bookings` and `calendar/bookings/cancel` |
| `resources.invoke(ref, action, input)` | calls a resource declared in `dependencies.resources` (section 2.6); op `resources/invoke`; returns its output (untrusted data) |

Every platform capability checks **locally first** that the permission is usable by this action (declared by the action and granted by the workspace, with `implies` expanded). If not, it raises `PERMISSION_DENIED` with `details {reason: "permission_not_granted", permission}` and sends nothing, so local tests fail exactly like the platform would. On the platform the gateway checks again. Locally, the CLI and the test harnesses provide fakes (`tapaworker.mocks.json` in `tapaworker dev`; `FakeCRM`, `FakeEmail`, `FakeCalendar`, `FakeKnowledge`, `FakeResources` in the testing packages) that apply the same request rules and limits as the gateway.

### 3.4 Platform gateway

The platform capabilities in 3.3 are calls to the platform gateway. Resource code never calls it directly: the SDK does, and it is the only way code reaches workspace data. The request and response of each op are in [`platform-gateway.schema.json`](platform-gateway.schema.json).

**Transport.** On the platform the invocation envelope carries the egress proxy (`proxy_url`, `token`) and the gateway URL `http://platform.internal/v1`. The SDK sends each call as

```
POST http://platform.internal/v1/<op> HTTP/1.1          <- absolute form, sent to the proxy at proxy_url
Host: platform.internal
Proxy-Authorization: Basic base64("tw:" + token)
Content-Type: application/json
Content-Length: <n>                                      <- required; no chunked bodies; at most 1 MB
Idempotency-Key: <64 hex>
X-Tapaworker-Trace: <trace_id>
```

over a plain connection to the proxy (never `CONNECT`, never a DNS lookup of `platform.internal`, never the process-wide proxy settings). The proxy checks the token and forwards the call to the platform; responses are at most 1 MB. SDKs expose this as `createGatewayServices({url, proxyUrl, token})` (TypeScript) and `gateway_services(url, proxy_url, token)` (Python), which return the `knowledge`, `resources`, `crm`, `email` and `calendar` services the runtime passes to the runner.

**Ops** (all `POST`, under `/v1`):

| Op | Permission | Request → `data` | Counted |
|---|---|---|---|
| `knowledge/search` | knowledge.read | `{query ≤2000, limit 1–50 (5), filters?}` → `{results: [{id, text, score, title, source, metadata}]}` | – |
| `knowledge/documents` | knowledge.write | `{title, text ≤200 000, mime: text/plain \| text/markdown, source_ref?}` → `{document_id, status}` | – |
| `knowledge/documents/delete` | knowledge.write | `{document_id}` (only documents this install created) → `{deleted}` | – |
| `crm/contacts/search` | crm.read | `{email? \| phone? \| query?, limit ≤50 (10)}` → `{contacts: [{id, email, phone, firstname, lastname, company}]}` | – |
| `crm/contacts/get` | crm.read | `{id}` → `{contact}` | – |
| `crm/contacts/upsert` | crm.write | `{records: [{email? \| phone?, properties {}}]}` → `{ids}` | records |
| `crm/notes` | crm.write | `{contact_id, body ≤10 000}` → `{note_id}` | 1 record |
| `email/send` | email.send | `{to [], cc []?, subject ≤200, text ≤100 000, html?, reply_to?}` → `{sent, captured, message_ids}` | recipients (to + cc) |
| `calendar/availability` | calendar.read | `{start_date, end_date (≤14 days), time_zone?}` → `{slots: [iso]}` | – |
| `calendar/bookings` | calendar.write | `{start, attendee {name, email, time_zone, phone?}, notes?}` → `{uid, start}` | – |
| `calendar/bookings/cancel` | calendar.write | `{uid, reason?}` → `{cancelled}` | – |
| `resources/invoke` | a declared dependency | `{ref "<id>@<range>", action, input}` → `{output}` | – |

**Responses.** Success is HTTP 200 with `{"ok": true, "data": {...}, "usage": {"cost_usd": 0.0004, "counted": 1}}`; the SDK returns `data` (or the list or object inside it, as in 3.3). Failure is `{"ok": false, "error": {"code", "message", "retryable", "details": {"reason"?, ...}}}` with the status for its code: 400 `INVALID_INPUT`, 401 `UNAUTHORIZED` (the workspace's connector rejected its credentials), 403 `PERMISSION_DENIED`, 404 `NOT_FOUND`, 412 `CONFIG_MISSING` (the workspace has not connected that service), 429 `RATE_LIMITED`, 500 `INTERNAL`, 502 `UPSTREAM_ERROR`, 504 `TIMEOUT`. The SDK raises the matching error with the gateway's `code`, `message`, `retryable` and `details` unchanged, so code can branch on `details.reason` (the values are listed in [`error-codes.yaml`](error-codes.yaml)). A response that is not in this format (for example the proxy refusing the token with 407) maps by status: 407 → `PERMISSION_DENIED` `reason: token_invalid`, 413 → `INVALID_INPUT`, other statuses as in `ctx.fetch`. A connection failure is `UPSTREAM_ERROR` (retryable), and running out of time is `TIMEOUT`; each call is bounded by the action's remaining time.

**Idempotency.** Every call carries `Idempotency-Key`, by default the lowercase hex SHA-256 of the UTF-8 text `<scope>` + `"\n"` + `<op>` + `"\n"` + `<canonical body>`, where `scope` is the task id, or the trace id when there is no task, or the invocation id when there is neither, and the canonical body is the request body as JSON with object keys sorted, no whitespace, and non-ASCII characters written as-is. The platform remembers the result of every write op for 24 hours per install and key, and answers a repeat with the stored result instead of acting again: an approved re-run of a task does not send the same email twice. Pass your own key (`idempotencyKey` / `idempotency_key`) when two identical writes in one task are really meant.

**Security.** The token in `Proxy-Authorization` identifies the invocation (install, version, action, granted permissions, declared dependencies, call chain); it expires with the invocation and is redacted from logs and output like a secret. The gateway checks, in order: the token, the workspace, that the install is active and the version approved and not yanked, the permission (declared by the action and still granted), the limits, then safe mode. It logs each call (op, status, counts; never the payload).

## 4. Local runner protocol

Both SDKs ship an executable runner that the CLI uses for resources in either language:

- Python: `python -m tapaworker.runner --project <dir>`
- TypeScript: `tapaworker-runner --project <dir>`

The runner:

1. Reads **one** JSON request from stdin, up to EOF.
2. If `protocol` is `tapaworker.describe/1`, writes the describe response (see [`describe.schema.json`](describe.schema.json)). This is the resolved manifest: defaults applied, every schema inlined, and actions checked against their registered handlers.
3. Otherwise processes a `tapaworker.invoke/1` request as in section 3.1.
4. Writes **exactly one** JSON response to stdout, followed by a newline. Logs and anything the code prints go to stderr.
5. Exits with `0` whenever it wrote a response, even an error response. A non-zero exit means the runner itself crashed. The caller then treats the invocation as `INTERNAL`.

If the manifest is invalid, or the entry module fails to load, the runner still answers:

- A describe request gets `status: "error"`. The `error.code` is `MANIFEST_INVALID` (with `details.issues`: a list of `{code, path, message}`, using the §2.8 codes plus `handler_missing`, `handler_undeclared` and `handler_not_allowed` for mismatches between actions and handlers) or `LOAD_FAILED` (the entry could not be imported).
- An invoke request gets an `INTERNAL` error.

## 5. Examples per type

The full, valid manifests are in [`conformance/manifests/valid/`](conformance/manifests/valid/):

| Type | Fixture |
|---|---|
| tool | `tool-minimal.yaml`, `tool-full.yaml` |
| integration | `integration-oauth.yaml`, `integration-api-key.yaml` |
| skill | `skill-content-only.yaml`, `skill-with-actions.yaml` |
| workflow | `workflow.yaml` |
| data_connector | `data-connector.yaml` |
| knowledge_processor | `knowledge-processor.yaml` |

A minimal tool:

```yaml
schema_version: "1.0"
id: word-counter
name: Word counter
description: Counts the words and characters in a piece of text.
version: 1.0.0
type: tool
author: {name: Example Co}
license: MIT
runtime: {language: python, version: "3.12", entry: src/resource.py}
permissions: []
actions:
  - id: count
    name: Count words
    description: Counts the words and characters in the given text.
    input_schema: {type: object, properties: {text: {type: string}}, required: [text], additionalProperties: false}
    output_schema: {type: object, properties: {words: {type: integer}, characters: {type: integer}}, required: [words, characters]}
    permissions: []
    side_effects: none
    idempotent: true
    risk: low
    requires_approval: false
```

## 6. Conformance

[`conformance/README.md`](conformance/README.md) describes the fixture formats. An implementation conforms when:

- every file in `conformance/manifests/valid/` validates with no errors;
- every file in `conformance/manifests/invalid/` fails, and the code in its `# expected_error:` comment is among the reported codes;
- every `conformance/invoke/generic/*.json` fixture passes against any valid project;
- every `conformance/invoke/conformance/*.json` fixture passes against the conformance resource built with that SDK;
- every `conformance/platform/*.json` fixture passes against the SDK's gateway client (spec 1.1);
- every case in `conformance/workflow/templates.json` renders as stated (spec 1.1).
