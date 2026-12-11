---
"@tapaworker/manifest": minor
"@tapaworker/resource-sdk": minor
"@tapaworker/testing": minor
"@tapaworker/security": minor
"@tapaworker/cli": minor
---

Spec 1.5: the `policy` type. A policy is a rule a Worker follows, with no code: a `summary` the Worker reads and up to
20 tool rules whose verdict is `block` or `require_approval` (never `allow`), with conditions over the call's facts
(no regular expressions). It needs schema_version "1.5" and at least 3 evals to be published.
