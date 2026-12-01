---
"@tapaworker/cli": minor
"@tapaworker/testing": minor
---

Registry release (0.2.0). The CLI talks to the TapAworker registry (`spec/registry-api.yaml`): `login` verifies the token with `whoami`; new `publish` (local checks, checksum-verified upload, submit, `--wait`), `status`, `versions`, `info`, `search`, `deprecate`, `yank` and `requests list|show|claim|release`. The default base URL is now `https://api.tapaworker.in/registry` (the 0.1.x default is migrated automatically) and a `staging` profile is built in. Breaking: `deploy`, `deployment-status` and `rollback` still exit 2 but with error code `not_available` instead of `registry_unavailable`; `login` accepts only `twp_` developer tokens. `@tapaworker/testing` adds `customRunnerTarget()` so the conformance suite can run against any async invoke function (for example a deployed Lambda).
