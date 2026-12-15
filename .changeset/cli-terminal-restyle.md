---
"@tapaworker/cli": minor
---

A calmer, clearer terminal. In a terminal every command starts with a header that shows the CLI version, each step has
a spinner while it runs and its time when it ends, results end in a ✓ or ✗ summary, and a **Next** box shows the
commands that usually come next. Errors start with ✗ and a `fix:` line that says what to do. `tapaworker --help` groups
the commands into Start, Build, Publish and Account, with examples. `tapaworker create` is guided: it asks what you are
building, which template, the language, the name and the folder, and offers to install dependencies; `--install` now
runs `npm install` for TypeScript projects too. Pipes and CI get the same
lines without spinners or boxes; `--json` output and exit codes do not change. `deploy`, `deployment-status` and
`rollback` still exit 2 but no longer appear in `--help`.
