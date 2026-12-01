# Security policy

## Reporting a vulnerability

Please do **not** open a public issue, discussion or pull request for a security problem.

Report it privately through **GitHub private vulnerability reporting**: open this repository's **Security** tab and choose **Report a vulnerability**. If you cannot use GitHub, email **support@tapaworker.com** with the subject `SECURITY: <short summary>`, and we will move the conversation to a private advisory.

Include:

- the affected package and version (`@tapaworker/cli@0.1.0`, `tapaworker-resource-sdk==0.1.0`, ...);
- what an attacker can do, and under which conditions;
- steps or a minimal resource project that reproduces it;
- any suggested fix.

## What to expect

| When | What |
|---|---|
| 3 working days | We acknowledge your report. |
| 10 working days | We confirm the issue (or explain why it is not one) and agree a disclosure date with you. |
| 90 days at most | We release a fix and publish a GitHub security advisory crediting you, unless you prefer to stay anonymous. |

We do not take legal action against good-faith research that respects this policy, avoids privacy violations and service disruption, and gives us reasonable time to fix the issue before disclosure.

## Scope

In scope:

- the SDKs (`@tapaworker/resource-sdk`, `tapaworker-resource-sdk`) and testing packages, for example an allowlist bypass in `ctx.fetch`, secrets that escape redaction, or permission checks that can be skipped;
- the `tapaworker` CLI and its local runner;
- `@tapaworker/security`, if a realistic resource can hide a dangerous pattern from it (report the evasion with an example);
- the spec, if a rule as written allows an unsafe resource;
- the release pipeline and GitHub Actions in this repository.

Out of scope here (report them the same way, and we will route them): the hosted TapAworker platform, Admin and the registry.

## Supported versions

Before 1.0, only the latest release line gets security fixes. After 1.0, the latest minor of the current major and of the previous major does.

## Releases

Packages are published only from GitHub Actions, through npm and PyPI **trusted publishing**. No long-lived registry tokens exist. npm packages carry provenance attestations; verify them with `npm audit signatures`.
