# {{resource_name}}

A TapAworker **skill**: instructions a Worker follows (`SKILL.md`) plus actions it calls while following them.

- `SKILL.md` teaches BANT lead qualification: what to ask, in which order, and when to stop.
- `score_lead` is deterministic scoring: same answers, same grade. This keeps the judgement auditable instead of leaving it to the model.
- `find_answer` uses `ctx.knowledge.search` (permission `knowledge.read`) to return the workspace's approved answers. The platform provides the knowledge base; tests use `fake_knowledge`.

A skill can also be **content-only**: delete `runtime` and `actions`, set `permissions: []`, and keep `instructions`.

## Develop

```bash
pip install -r requirements.txt tapaworker-testing
pytest
python -m tapaworker invoke score_lead --input '{"budget_confirmed": true, "need": "strong"}'
```
