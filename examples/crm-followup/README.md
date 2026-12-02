# CRM follow-up (TypeScript, platform capabilities)

Looks a lead up in the workspace's CRM and emails them a short follow-up, optionally with a summary of a web page
from another resource. It shows how to:

- use **platform-mediated permissions** (`crm.read`, `email.send`) through `ctx.crm` and `ctx.email`. There is no
  `network.allow`: the workspace's own CRM and TapAworker's mail sender do the work through the platform gateway,
  and the code never sees their credentials;
- call **another resource** (`page-summary`, the Python example in [`../python-tool`](../python-tool/)) with
  `ctx.resources.invoke`, declared in `dependencies.resources`. On the platform the dependency is installed with this
  resource (one approval card) and runs with its own permissions;
- treat the dependency's output as untrusted data and keep going when it fails;
- handle **safe mode** (`captured` instead of `sent`) and the gateway's errors (`NOT_FOUND`, `CONFIG_MISSING`,
  `PERMISSION_DENIED` with `details.reason`);
- test all of it offline with `createFakePlatform` from `@tapaworker/testing`, and try it in `tapaworker dev` with
  the fakes in `tapaworker.mocks.json`.

| File | What |
|---|---|
| `tapaworker.resource.yaml` | Two actions; `crm.read` + `email.send`; `dependencies.resources: page-summary@^1.0.0` |
| `src/index.ts` | `find_contact` and `send_follow_up` with `ctx.crm.contacts.search`, `ctx.resources.invoke`, `ctx.email.send` |
| `test/index.test.ts` | Fake CRM, fake mail sender and a fake `page-summary` |
| `tapaworker.mocks.json` | Fakes for `tapaworker dev`: one CRM contact and a canned `page-summary` answer |

## Run it

```bash
npm install
npx tapaworker validate
npx tapaworker test        # standard report, including the unit tests
npx tapaworker dev         # playground; emails go to the fake outbox printed in the terminal
```

`send_follow_up` has `risk: high` (it sends email, a high-risk permission), so it sets `requires_approval: true`.
On the platform `email.send` is limited to 20 recipients per call and 200 per day per install by default; over that,
the call is refused with `PERMISSION_DENIED` (`details.reason: "approval_required"`) until the workspace Owner approves.
