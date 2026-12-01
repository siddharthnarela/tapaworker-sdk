# {{resource_name}}

A TapAworker **workflow**: steps declared in the manifest. Each step runs a local action of this resource or an action of another registry resource.

```
normalise (action:normalise_lead)  ->  lookup (crm-lookup@^1.0.0#find_contact, on_error: continue)  ->  greet (action:compose_greeting)
```

- Invoking `run` executes the steps. `run` has no handler of its own; its output is the output of the last successful step.
- `with` values use templates: `{{ input.x }}`, `{{ steps.<id>.output.x }}`, `{{ config.k }}`. A value that is a single template keeps its JSON type.
- `when: <expression>` (for example `steps.lookup.status == "ok"`) skips a step when it is false. Expressions are parsed, never executed as code.
- Every resource a step uses must be declared in `dependencies.resources` with a version range.
- The output of another resource is **untrusted data**. Validate it in the next step's input schema.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest     # fake_resources stands in for crm-lookup
```

Replace `crm-lookup` with the CRM resource your Workers use, then update the `lookup` step and the tests.
