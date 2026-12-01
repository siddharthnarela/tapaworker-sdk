# Lead intake (TypeScript workflow)

A `workflow` resource chains steps. The `run` action has no handler of its own: the SDK executes the `steps` in the manifest in order:

```
normalise (action:normalise_lead) → score (action:score_lead) → lookup (crm-lookup@^1.0.0#find_contact, on_error: continue)
    → greet_known (when the CRM knows the contact) │ greet_new (otherwise)
```

It shows:

- local steps (`action:<id>`), which run in process with their schemas and permissions enforced;
- a step that calls **another resource** (`crm-lookup`), declared in `dependencies.resources` and reached through `ctx.resources.invoke`. Tests mock it;
- `{{ input.x }}`, `{{ steps.<id>.output.x }}` templates, `when` conditions on another step's output or status, and `on_error: continue`;
- the output of `run`, which is the output of the last step that succeeded.

## Run it

```bash
npm install
npx tapaworker validate
npx tapaworker test
npm test
```

The tests (`test/workflow.test.ts`) cover a known contact, a new lead, a CRM outage that the workflow tolerates, and a bad phone number that fails the whole run.
