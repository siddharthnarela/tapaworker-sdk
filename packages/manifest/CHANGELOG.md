# @tapaworker/manifest

## 0.3.1

### Patch Changes

- `tapaworker publish` and `tapaworker status` no longer crash when the registry's report has no `checks` list. `tapaworker validate` warns that the registry does not accept `auth.type: oauth2` yet (`oauth_not_supported_yet`).

## 0.3.0

### Minor Changes

- Platform release (0.3.0, spec 1.1.0). Resources can use the workspace's own systems through the platform gateway (SPEC.md §3.4): `ctx.crm` (contacts search/get/upsert, notes), `ctx.email.send`, `ctx.calendar` (availability, bookings create/cancel), `ctx.knowledge.addDocument` / `deleteDocument`, and `ctx.resources.invoke` for any resource declared in `dependencies.resources` (the declared range is sent). Every capability checks the permission locally first (`PERMISSION_DENIED`, `details.reason: "permission_not_granted"`, nothing sent); gateway errors keep their code, retryable and `details.reason`; every call carries a default `Idempotency-Key`. The runtime wires the services with `createGatewayServices({ url, proxyUrl, token })` (node:http absolute-form requests to the egress proxy, never the global dispatcher); the runner accepts `services`. New `FakePlatform` and `createMockServices`: the runner builds fakes from `tapaworker.mocks.json` when env is local. `@tapaworker/testing` adds `createFakePlatform` (FakeCRM, FakeEmail, FakeCalendar, FakeKnowledgeBase, FakeResourceRegistry), `startFakeGateway` (a fake egress proxy on a real socket), `runPlatformConformance` and `runWorkflowTemplateConformance`, and `invoke(..., { platform | services | crm | email | calendar })`. The CLI's publish checks accept the newly supported permissions (`knowledge.*`, `crm.*`, `email.send`, `calendar.*`) and `dependencies.resources`, and warn about workflow `when` / `on_error: retry` (refused by the registry); `tapaworker dev` reports the fakes in use. `@tapaworker/manifest` accepts `schema_version: "1.1"`, ships `platform-gateway.schema.json` and adds `registrySupportedPermissions()`. Step-5 permission refusals now include `details.reason: "permission_not_granted"`; workflow templates referencing anything but input/steps/config resolve to null in both SDKs (spec/conformance/workflow/templates.json).

## 0.2.0

No changes in this release.
