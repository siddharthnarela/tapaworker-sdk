# @tapaworker/cli

## 0.9.0

### Minor Changes

- Spec 1.12: `helpers: true` on an office Worker's role lets it split a bigger task over temporary helpers. Off by default.
- Spec 1.12: `outcomes` on a role names up to 5 results the Worker is hired for. The platform counts them. New code: `outcome_invalid`.
- Spec 1.12: `channels` on an office Worker's role says where it can write to people: `whatsapp`, `texts`, `linkedin` drafts.
- A new README: what it is for, a first result in minutes, and answers to common problems.
- Links in the command go to forge.tapaworker.in; the old address no longer exists.
- Spec 1.12: a background action may run up to 900 seconds (15 minutes) instead of 300.

## 0.8.0

### Minor Changes

- Spec 1.11: `connects_to {name, website}` on a tool or integration says which outside system it works in. A business
  reads it, with the web addresses, what each action does there and the keys it needs, before it hires a Worker that
  uses the tool. New code: `connects_to_invalid`. Write `schema_version: "1.11"` in quotes.
- An office Worker's role may name the actions of your own published tools in `tools`: `<resource-id>__<action-id>`.

## 0.7.0

### Minor Changes

- Spec 1.10: a role (or a packaged Worker's role) on an office-task base can bring `lists`, the records it keeps for a
  business: fields, stages and which stages a person decides. Hiring the Worker creates them in the business's Records.
  A new version in the same major may add fields and stages, not remove them. A list about job applicants can't have a field for age,
  gender, religion, caste, marital status or similar. New codes: `list_invalid`, `duplicate_list_id`,
  `list_protected_field`. Write `schema_version: "1.10"` in quotes.

## 0.6.0

### Minor Changes

- Spec 1.9: an action can say what it does outside the platform (`effect`: sends, books, writes, deletes, spends), and
  evals can check tool calls (`expect.calls`, `expect.does_not_call`). An action with `side_effects: external` needs
  2 evals, one where the Worker should use it and one where it should not (`acting_tests_missing`; a warning below
  `schema_version: "1.9"`, which the registry needs before publishing). New codes: `effect_mismatch`,
  `unknown_action`, `effect_missing` (warning). `effect: spends` must set `requires_approval: true`.

## 0.5.0

### Minor Changes

- d29a91c: A calmer, clearer terminal. In a terminal every command starts with a header that shows the CLI version, each step has
  a spinner while it runs and its time when it ends, results end in a ✓ or ✗ summary, and a **Next** box shows the
  commands that usually come next. Errors start with ✗ and a `fix:` line that says what to do. `tapaworker --help` groups
  the commands into Start, Build, Publish and Account, with examples. `tapaworker create` is guided: it asks what you are
  building, which template, the language, the name and the folder, and offers to install dependencies; `--install` now
  runs `npm install` for TypeScript projects too. Pipes and CI get the same lines without spinners or boxes; `--json`
  output and exit codes do not change. `deploy`, `deployment-status` and `rollback` still exit 2 but no longer appear in
  `--help`.

### Patch Changes

- @tapaworker/manifest@0.5.0
  - @tapaworker/resource-sdk@0.5.0
  - @tapaworker/security@0.5.0
  - @tapaworker/testing@0.5.0

## 0.4.1

### Patch Changes

- `tapaworker create`: new TypeScript projects install again (they asked for a `@tapaworker/cli` version that was never
  published). `tapaworker package` now includes the instructions of the skills bundled in a packaged Worker, so such a
  Worker can be published. `tapaworker create --install` shows pip's real error.
- Updated dependencies
  - @tapaworker/manifest@0.4.1
  - @tapaworker/resource-sdk@0.4.1
  - @tapaworker/testing@0.4.1
  - @tapaworker/security@0.4.1

## 0.4.0

### Minor Changes

- 602193d: Spec 1.2: actions may set `background: true` (long jobs that the platform runs in tasks only, up to 300 s). New
  checks `schema_version_too_low` and `background_not_allowed`, and the warning `long_action_not_background`. The
  knowledge-processor templates now ask for 30 s, the platform's limit for other actions.
- 2cf930a: Spec 1.5: the `policy` type. A policy is a rule a Worker follows, with no code: a `summary` the Worker reads and up to
  20 tool rules whose verdict is `block` or `require_approval` (never `allow`), with conditions over the call's facts
  (no regular expressions). It needs schema_version "1.5" and at least 3 evals to be published.
- c94cf93: Spec 1.6: the `role` type. A role is a job a Worker does, built on a platform base role: its own title, duties and
  direction, plus added skills, policies and low-risk tools; it keeps the base's channels, safety tools and required
  policies. It needs schema_version "1.6" and at least 3 evals to be published.
- 71d1032: Spec 1.4: `evals`, quality tests the platform runs with a Worker that has the resource, and content-only skills are
  publishable with at least 3 of them (`tapaworker publish` checks it; warning `evals_missing`).
- c94cf93: Spec 1.7: the `voice` type (an ElevenLabs default or Voice Library voice for phone Workers: voice id, a live-call model,
  languages, tuning and samples; no clones) and `role.voice`. Voices need no evals; the platform runs voice checks.
- 3504653: Spec 1.8: the `worker` type, a packaged Worker. A role plus up to 5 bundled skills, 5 policies and a voice, reviewed and
  published as one; bundled parts become `<worker>__<part>` resources that follow the Worker's state. Validators check
  unique part ids (`duplicate_part_id`) and a bundled voice vs `role.voice` (`worker_voice_conflict`); the CLI checks
  each bundled skill's `docs/` file has the platform's sections.
- 7911c3c: Spec 1.3: a resource may define `results`, result types the platform's Manager can ask Workers to deliver (inline
  object schema, optional examples). New checks `duplicate_result_id` and `result_schema_not_object`; `results` needs
  schema_version "1.3".

### Patch Changes

- Updated dependencies [602193d]
- Updated dependencies [2cf930a]
- Updated dependencies [c94cf93]
- Updated dependencies [71d1032]
- Updated dependencies [c94cf93]
- Updated dependencies [3504653]
- Updated dependencies [7911c3c]
  - @tapaworker/manifest@0.4.0
  - @tapaworker/resource-sdk@0.4.0
  - @tapaworker/testing@0.4.0
  - @tapaworker/security@0.4.0

## 0.3.1

### Patch Changes

- `tapaworker publish` and `tapaworker status` no longer crash when the registry's report has no `checks` list. `tapaworker validate` warns that the registry does not accept `auth.type: oauth2` yet (`oauth_not_supported_yet`).
- Updated dependencies
  - @tapaworker/manifest@0.3.1
  - @tapaworker/resource-sdk@0.3.1
  - @tapaworker/testing@0.3.1
  - @tapaworker/security@0.3.1

## 0.3.0

### Minor Changes

- Platform release (0.3.0, spec 1.1.0). Resources can use the workspace's own systems through the platform gateway (SPEC.md §3.4): `ctx.crm` (contacts search/get/upsert, notes), `ctx.email.send`, `ctx.calendar` (availability, bookings create/cancel), `ctx.knowledge.addDocument` / `deleteDocument`, and `ctx.resources.invoke` for any resource declared in `dependencies.resources` (the declared range is sent). Every capability checks the permission locally first (`PERMISSION_DENIED`, `details.reason: "permission_not_granted"`, nothing sent); gateway errors keep their code, retryable and `details.reason`; every call carries a default `Idempotency-Key`. The runtime wires the services with `createGatewayServices({ url, proxyUrl, token })` (node:http absolute-form requests to the egress proxy, never the global dispatcher); the runner accepts `services`. New `FakePlatform` and `createMockServices`: the runner builds fakes from `tapaworker.mocks.json` when env is local. `@tapaworker/testing` adds `createFakePlatform` (FakeCRM, FakeEmail, FakeCalendar, FakeKnowledgeBase, FakeResourceRegistry), `startFakeGateway` (a fake egress proxy on a real socket), `runPlatformConformance` and `runWorkflowTemplateConformance`, and `invoke(..., { platform | services | crm | email | calendar })`. The CLI's publish checks accept the newly supported permissions (`knowledge.*`, `crm.*`, `email.send`, `calendar.*`) and `dependencies.resources`, and warn about workflow `when` / `on_error: retry` (refused by the registry); `tapaworker dev` reports the fakes in use. `@tapaworker/manifest` accepts `schema_version: "1.1"`, ships `platform-gateway.schema.json` and adds `registrySupportedPermissions()`. Step-5 permission refusals now include `details.reason: "permission_not_granted"`; workflow templates referencing anything but input/steps/config resolve to null in both SDKs (spec/conformance/workflow/templates.json).

### Patch Changes

- Updated dependencies
  - @tapaworker/resource-sdk@0.3.0
  - @tapaworker/testing@0.3.0
  - @tapaworker/manifest@0.3.0
  - @tapaworker/security@0.3.0

## 0.2.0

### Minor Changes

- b2db6b2: Registry release (0.2.0). The CLI talks to the TapAworker registry (`spec/registry-api.yaml`): `login` verifies the token with `whoami`; new `publish` (local checks, checksum-verified upload, submit, `--wait`), `status`, `versions`, `info`, `search`, `deprecate`, `yank` and `requests list|show|claim|release`. The default base URL is now `https://api.tapaworker.in/registry` (the 0.1.x default is migrated automatically) and a `staging` profile is built in. Breaking: `deploy`, `deployment-status` and `rollback` still exit 2 but with error code `not_available` instead of `registry_unavailable`; `login` accepts only `twp_` developer tokens. `@tapaworker/testing` adds `customRunnerTarget()` so the conformance suite can run against any async invoke function (for example a deployed Lambda).

### Patch Changes

- Updated dependencies [b2db6b2]
  - @tapaworker/testing@0.2.0
  - @tapaworker/resource-sdk@0.2.0
  - @tapaworker/manifest@0.2.0
  - @tapaworker/security@0.2.0
