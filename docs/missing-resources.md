# From a missing resource to a published one

Most resources start as a gap: a business asks TapAworker for a Worker, and the Worker needs a capability that does not exist in Silo yet. This page follows one gap from the moment it is detected to the moment it is filled.

## 1. A gap is detected

When TapAworker assembles a Worker, from a client's hire request or from a job description tried in the Admin **Lab**, it maps each duty in the role to resources in the library. If a duty has no matching part (a tool, an integration, a skill, a policy, a workflow, a data connector or a knowledge processor), the builder records a **gap**. A gap has:

- what is missing, in the builder's own words (for example "No integration can create a deal in Zoho CRM");
- a **suggested type** (`tool`, `integration`, `skill`, ...);
- examples: the duties or job-description lines that needed it;
- where it came from: client hire requests, Lab builds, or both.

The same gap reported by many requests is recorded once, with a count.

## 2. The gap appears in Admin, ranked by demand

TapAworker staff see every gap in **Admin → Missing resources**. The list is ranked by **demand**: first by the number of open client requests the gap blocks, then by how often it was reported. A gap that blocks a paying client's hire sits at the top.

Each gap has a status:

| Status | Meaning |
|---|---|
| `open` | Nobody has picked it up |
| `in_progress` | Assigned to someone who is building the resource |
| `resolved` | Filled. No rebuild reports it any more. |
| `wont_do` | Deliberately not built (out of scope, unsafe, or handled another way) |

## 3. The gap becomes a resource request

Someone with the `gaps.manage` permission opens the gap and assigns it. That turns it into a resource request, which goes to a TapAworker engineer or to developers. The detail view shows exactly what to build: the builder's description, the suggested type, the example duties, and the client requests that are waiting.

Before you write code, turn the gap into a manifest sketch:

| Gap says | Manifest decision |
|---|---|
| "create a deal in Zoho CRM" | `type: integration`, action `create_deal`, permission `crm.write`, `side_effects: write`, `auth.type: oauth2` |
| "look up today's exchange rate" | `type: tool`, action `convert`, `internet.read`, `network.allow: [api.frankfurter.app]` |
| "never promise refunds" | `type: policy` (spec 1.5): a `summary` plus rules that block or need approval, 3 evals |
| "how to handle a refund request" | `type: skill`, content-only `SKILL.md`, no runtime, 3 evals |
| "a Worker that does clinic follow-up from start to finish" | `type: worker` (spec 1.8): a role with the skills and policies it needs, 3 evals |
| "no role template for clinic follow-up" | `type: role` (spec 1.6) on a base role: title, duties, added skills / policies, 3 evals |

Pick the narrowest permissions and the exact hosts. Ask for `requires_approval: true` on anything that writes or acts in the outside world with high risk.

## 4. Build, test and package it

```bash
tapaworker create zoho-deals --language typescript --template api-integration --name "Zoho deals"
cd zoho-deals
# edit tapaworker.resource.yaml and src/
tapaworker test        # schema checks, conformance, your tests, security checks
tapaworker package     # dist/zoho-deals-1.0.0.tapaworker.tgz
```

See the [quickstart](quickstart.md) and the [SDK guides](sdk-typescript.md) for each step.

## 5. Fill the gap

When a resource that answers a request is approved, it is entered in the gap's **Filled by** field as `id@version`, for example `zoho-deals@1.0.0` (staff can also enter one by hand). **Recheck** then rebuilds every client request and Lab build that reported the gap:

- If no rebuild reports the gap any more, it resolves itself, and the blocked client requests move on to staffing.
- If some still report it, the gap stays open, and the detail view shows which requests still see it and why. Usually the new resource covers only part of the duty, so the next version needs another action.

## 6. Requests for developers

Staff can turn a gap into a **resource request** in Admin (**Turn into request**): a specification, acceptance criteria and a suggested resource type. Developers then see it in the CLI and in the portal under **Requests**, where they can also watch a request someone else claimed:

1. `tapaworker requests list` and `tapaworker requests show <req_id>` show open requests.
2. `tapaworker requests claim <req_id>` reserves it for 14 days (`release` gives it back).
3. `tapaworker publish --request <req_id> --wait` links the submission to the request (status `submitted`).
4. The registry validates it, and a reviewer approves it. A resource that answers a request starts public, so the customer who needed it can use it. Approval closes the request and fills the gap with `id@version`, the same as a staff fill in step 5.

See [Publishing](publishing.md) for the whole flow.
