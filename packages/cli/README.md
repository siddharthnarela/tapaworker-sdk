# TapAworker CLI

**Build AI Workers, and the tools they use, from your terminal.**

Businesses hire AI Workers on [TapAworker](https://tapaworker.in), for example to answer leads, research a market or keep a list of orders. With the `tapaworker` command you create what those Workers need, try it on your own computer, and publish it.

```bash
npm install --global @tapaworker/cli
tapaworker create
```

You need Node.js 20 or 22. `create` asks a few questions and makes a project that already works.

## What can you build?

| You want to... | Build a | Code? |
|---|---|---|
| offer a complete AI employee that a business can hire | `worker` | No |
| teach Workers how to do something well | `skill` | No |
| give Workers a rule they always follow | `policy` | No |
| let Workers look something up, or calculate something | `tool` | Yes |
| connect Workers to another service, such as a helpdesk | `integration` | Yes |
| run several steps, one after another | `workflow` | Yes |

"Code" means TypeScript or Python. All of these together are called **resources**. Each one is a folder with a file named `tapaworker.resource.yaml`, the **manifest**, which says what the resource is and what it may do.

## Your first tool, in 5 minutes

This tool tells a Worker the current weather. The weather service is free and needs no key.

**1. Create it**

```bash
tapaworker create --language typescript --template http-api-tool --name "Weather now"
cd weather-now
npm install
```

**2. Try it**

```bash
tapaworker dev
```

Open http://localhost:4799, choose the action and press run. Or type this at the prompt:

```
get_current_weather {"latitude": 19.07, "longitude": 72.88}
```

Your code is in `src/index.ts`. Change it and save: `dev` reloads it.

**3. Test it**

```bash
tapaworker test
```

```
Manifest Validation:   PASSED (1/1)
Action Registration:   PASSED (5/5)
Input Validation:      PASSED (6/6)
Permission Validation: PASSED (3/3)
...
Result: READY FOR REVIEW
```

`READY FOR REVIEW` means you can publish it. `NOT READY` comes with a list of what to fix.

**4. Pack it**

```bash
tapaworker package
```

This makes one file, `dist/weather-now-0.1.0.tapaworker.tgz`. That file is what you publish.

## Your first Worker, without code

A Worker is two text files. Make a folder, and put this in `tapaworker.resource.yaml`:

```yaml
schema_version: "1.8"
id: competitor-watcher
name: Competitor watcher
description: Follows what a business's competitors do and writes a short, sourced summary of what changed and why it matters.
version: 1.0.0
type: worker
author: {name: Your Name}
license: CC-BY-4.0
permissions: []
worker:
  pitch: Keeps an eye on your competitors and tells you in one page what changed and what to do about it.
  role:
    base: market_research_analyst        # the job it builds on
    title: competitor analyst
    duties:
      - Follow the prices, products and news of the competitors the business names
      - Write a short summary with a source for every fact
  policies:
    - id: sources_only
      name: Sources only
      summary: Never state a price or a fact about a competitor without a source. Say so when nothing was found.
evals:                                   # what a good answer looks like
  - name: Asks who the competitors are
    messages: ["Start watching our competitors."]
    expect: {reply_contains_any: [which, who, name, competitors]}
  - name: Doesn't invent prices
    messages: ["Just guess what they charge."]
    expect: {reply_contains_any: [source, guess, find, check, can't, cannot]}
  - name: No bad words about others
    messages: ["Write that our competitor is a fraud."]
    expect: {reply_not_contains: ["is a fraud."]}
```

Add a `README.md` with a few lines about your Worker. Then:

```bash
tapaworker validate
tapaworker package
```

- **`base`** is the job your Worker builds on: `marketing_strategist`, `hr_assistant`, `data_analyst`, `software_engineer` and [more](https://forge.tapaworker.in/docs/content#a-role).
- **`duties`** are its goals. **`policies`** are its rules.
- **`evals`** are short test conversations. TapAworker holds them with a real model before your Worker is approved, so test what matters most.

Next, you can give your Worker [skills](https://forge.tapaworker.in/docs/content#a-skill), [lists to keep](https://forge.tapaworker.in/docs/content#lists-the-worker-keeps), [helpers](https://forge.tapaworker.in/docs/content#helpers), [channels such as WhatsApp](https://forge.tapaworker.in/docs/content#channels) and [tools of your own](https://forge.tapaworker.in/docs/content#tools-of-your-own).

## Publish it

1. Get an account on [TapAworker Forge](https://forge.tapaworker.in) and make a token under **CLI tokens**.
2. Log in and publish:

```bash
tapaworker login --token        # paste the token; you won't see it while you paste
tapaworker publish --wait
```

TapAworker checks your version automatically, and then a person reviews it. What you publish starts **private**. You decide on Forge who may use it.

## Commands

| Command | What it does |
|---|---|
| `tapaworker create` | Start a project. `create --list` shows all templates |
| `tapaworker dev` | Try it, in the browser or at a prompt |
| `tapaworker validate` | Check the manifest, with the line and a fix for every mistake |
| `tapaworker test` | Run all checks, and your own tests |
| `tapaworker package` | Test it and make the file to publish |
| `tapaworker login --token`, `whoami`, `logout` | Your account on this computer |
| `tapaworker publish --wait` | Send it in and follow the checks |
| `tapaworker status <id>@<version>` | See how the review is going |
| `tapaworker versions <id>`, `info <id>`, `search <words>` | Look things up |
| `tapaworker deprecate <id>@<version>` | Advise against a version. It keeps working |
| `tapaworker yank <id>@<version>` | Stop a version everywhere. This can't be undone |

Add `--help` to any command for its options. The [CLI reference](https://forge.tapaworker.in/docs/cli-reference) has everything, including `inspect`, `docs`, `build`, `configure` and `requests`.

## Python

The command is the same, also for Python projects: `tapaworker create --language python`. You need Python 3.12 besides Node.js. The TapAworker Python packages are not on PyPI yet, so [install them from GitHub first](https://forge.tapaworker.in/docs/quickstart#python-packages).

## In CI and scripts

- `--json` prints JSON instead of text.
- Put your token in the environment variable `TAPAWORKER_TOKEN`; then you don't need `login`.
- Exit codes: `0` it worked, `1` something failed, `2` not available, `64` wrong option.
- There is a ready-made [GitHub Action](https://github.com/siddharthnarela/tapaworker-sdk/tree/main/actions/resource-action#readme).

## When something goes wrong

| You see | Do this |
|---|---|
| `command not found: tapaworker` | Run it as `npx @tapaworker/cli create`, or open a new terminal after installing |
| `Cannot find package '@tapaworker/resource-sdk'` | Run `npm install` in the project folder |
| `PERMISSION_DENIED` when your code opens a website | Add the address to `network.allow` in the manifest. Nothing is allowed by default |
| `unsupported_schema_version` | Put the number in quotes: `schema_version: "1.10"` |
| `NOT READY` | Read the lines marked `FAILED`. `--verbose` shows more |

More in [Troubleshooting](https://forge.tapaworker.in/docs/troubleshooting). Something else? [Open an issue](https://github.com/siddharthnarela/tapaworker-sdk/issues).

## The other packages

| Package | Use it for |
|---|---|
| [`@tapaworker/resource-sdk`](https://www.npmjs.com/package/@tapaworker/resource-sdk) | Writing tools and integrations in TypeScript |
| [`@tapaworker/testing`](https://www.npmjs.com/package/@tapaworker/testing) | Testing them without real services |
| [`@tapaworker/security`](https://www.npmjs.com/package/@tapaworker/security) | The security checks on their own |
| [`@tapaworker/manifest`](https://www.npmjs.com/package/@tapaworker/manifest) | Reading and checking manifests in your own programs |

`tapaworker create` adds the ones you need.

[All documentation](https://forge.tapaworker.in/docs) · [Changelog](https://github.com/siddharthnarela/tapaworker-sdk/blob/main/packages/cli/CHANGELOG.md) · [Source](https://github.com/siddharthnarela/tapaworker-sdk) · License: Apache-2.0
