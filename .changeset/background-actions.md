---
"@tapaworker/manifest": minor
"@tapaworker/resource-sdk": minor
"@tapaworker/testing": minor
"@tapaworker/security": minor
"@tapaworker/cli": minor
---

Spec 1.2: actions may set `background: true` (long jobs that the platform runs in tasks only, up to 300 s). New
checks `schema_version_too_low` and `background_not_allowed`, and the warning `long_action_not_background`. The
knowledge-processor templates now ask for 30 s, the platform's limit for other actions.
