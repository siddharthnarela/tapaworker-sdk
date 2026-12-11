---
"@tapaworker/manifest": minor
"@tapaworker/resource-sdk": minor
"@tapaworker/testing": minor
"@tapaworker/security": minor
"@tapaworker/cli": minor
---

Spec 1.8: the `worker` type, a packaged Worker. A role plus up to 5 bundled skills, 5 policies and a voice, reviewed and
published as one; bundled parts become `<worker>__<part>` resources that follow the Worker's state. Validators check
unique part ids (`duplicate_part_id`) and a bundled voice vs `role.voice` (`worker_voice_conflict`); the CLI checks
each bundled skill's `docs/` file has the platform's sections.
