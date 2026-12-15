# What's available and what's coming

What you can use today, and what does not exist yet. TapAworker's registry takes resources from every developer with an account ([Publishing](publishing.md)).

| Area | Available today | Not available yet |
|---|---|---|
| **Packages** | CLI, manifest, security, TypeScript SDK and testing on [npm](https://www.npmjs.com/org/tapaworker) | The Python packages on PyPI ([how to install them now](quickstart.md#python-packages)) |
| **Code resources** | Tools, integrations, skills with actions, workflows, data connectors and knowledge processors, on Python 3.12 and Node.js 22 | Other runtimes, more than 512 MB of memory |
| **Content** | [Skills, policies, roles, voices and complete Workers](content.md), without code | Templates in `tapaworker create`; roles for task Workers; cloned voices |
| **Permissions** | `internet.*`, `knowledge.*`, `crm.*`, `email.send`, `calendar.*`, and calling other resources | `files.*`, `sheets.*`, `messaging.send`, `payments.*`, `database.*`, `workspace.*` |
| **Sign-in to other services** | API keys. OAuth with Google, Microsoft, HubSpot, Salesforce and Slack can be published; workspaces can connect each one once TapAworker has switched it on (ask before you build on one) | Other OAuth providers |
| **Long jobs** | [Background actions](concepts.md#background-actions) up to 5 minutes, where TapAworker's Manager is switched on | Longer jobs |
| **Workflows** | Steps one after another, calling your actions and other resources | `when` branches and `on_error: retry` |
| **Deliverables** | [Result types](concepts.md#result-types) you define, where TapAworker's Manager is switched on | |
| **Review** | Checks in a sandbox, conformance on the deployed function, quality tests with a real model, one reviewer, signed approvals | |
| **Access** | [Private, shared with a code, or public](teams-and-access.md#who-can-use-a-resource) | Release channels |
| **Portal** | Starter files, submissions, a [test area](testing.md#try-it-in-the-portal), usage, [logs](troubleshooting.md#when-it-fails-for-a-customer), requests, teams, tokens, your own account | |
| **Money** | | Paid resources |

Deploying and rolling back stay with TapAworker: there is no developer `deploy` command.

The manifest, the invocation protocol and the package format are versioned contracts, so what you publish today keeps working. See [versioning](../spec/versioning.md).
