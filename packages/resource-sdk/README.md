# TapAworker Resource SDK for TypeScript

**Write tools that AI Workers can use.**

On [TapAworker](https://tapaworker.in), businesses hire AI Workers. A Worker can talk and reason, but to look something up or do something in another service it needs a **tool**. You write the tool with this package. The platform runs it, safely, whenever a Worker needs it.

## Start here

The easiest start is the [TapAworker CLI](https://www.npmjs.com/package/@tapaworker/cli). It makes a complete project with this package in it:

```bash
npm install --global @tapaworker/cli
tapaworker create --language typescript --template basic-tool --name "My first tool"
cd my-first-tool
npm install
tapaworker dev
```

Building a Worker, a skill or a rule? Those [need no code](https://forge.tapaworker.in/docs/content), and not this package.

## How a tool works

A tool is two files that belong together.

**`tapaworker.resource.yaml`** says what the tool can do and what it may touch. Workers read the descriptions to decide when to use it.

```yaml
schema_version: "1.0"
id: currency-converter
name: Currency converter
description: Converts an amount of money from one currency to another at today's rate.
version: 1.0.0
type: tool
author: {name: Your Name}
license: Apache-2.0
runtime: {language: typescript, version: "22", entry: src/index.ts}
permissions: [internet.read]             # may read from the internet...
network: {allow: [api.frankfurter.dev]}  # ...but only from this address
actions:
  - id: convert
    name: Convert
    description: Converts an amount between two currencies. Use it when somebody asks what a price is in another currency.
    permissions: [internet.read]
    side_effects: read
    idempotent: true                     # calling it twice does no harm
    risk: medium                         # it uses the internet
    requires_approval: false
    input_schema:
      type: object
      additionalProperties: false
      required: [amount, from, to]
      properties:
        amount: {type: number, description: How much money}
        from: {type: string, description: "Currency to convert from, such as USD"}
        to: {type: string, description: "Currency to convert to, such as INR"}
    output_schema:
      type: object
      required: [converted, date]
      properties:
        converted: {type: number}
        date: {type: string}
    examples:
      - {name: 100 dollars in rupees, input: {amount: 100, from: USD, to: INR}}
```

**`src/index.ts`** does the work:

```ts
import { Resource, errors, z } from "@tapaworker/resource-sdk";

export default Resource.create({
  actions: {
    convert: {                                    // the same id as in the manifest
      description: "Converts an amount between two currencies.",
      permissions: ["internet.read"],
      input: z.object({ amount: z.number(), from: z.string(), to: z.string() }).strict(),
      output: z.object({ converted: z.number(), date: z.string() }),
      async execute(input, ctx) {
        const res = await ctx.fetch(`https://api.frankfurter.dev/v1/latest?base=${input.from}&symbols=${input.to}`);
        const body = (await res.json()) as { date: string; rates: Record<string, number> };
        const rate = body.rates[input.to];
        if (rate === undefined) throw errors.invalidInput(`Unknown currency ${input.to}`);
        return { converted: input.amount * rate, date: body.date };
      },
    },
  },
});
```

Three things to know:

1. **The input is checked before your code runs**, and your answer is checked afterwards. You don't have to.
2. **Your code gets `ctx`.** Everything outside your code goes through it.
3. **Nothing is allowed unless the manifest says so.** That is why businesses can trust a tool they didn't write.

## What `ctx` gives you

| You need | Use | Permission |
|---|---|---|
| a web request | `ctx.fetch(url)`, like the normal `fetch` | `internet.read`, or `internet.write` to change something |
| a setting | `ctx.config.get("units", "metric")` | |
| a password or API key | `ctx.secrets.require("api_key")` | |
| a log line | `ctx.logger.info("found", { count: 3 })` | |
| the business's own documents | `ctx.knowledge.search("opening hours")` | `knowledge.read` |
| the business's contacts | `ctx.crm.contacts.search({ email })` | `crm.read` |
| to send an email | `ctx.email.send({ to, subject, text })` | `email.send` |
| free times and bookings | `ctx.calendar.availability({ start_date, end_date })`, `ctx.calendar.bookings.create({ start, attendee })` | `calendar.read`, `calendar.write` |
| to know how long you have left | `ctx.remainingMs()` | |

Never use the normal `fetch`, `axios` or `http`: the security check stops them, because they go around the rules.

### Settings and secrets

Say in the manifest what the business has to fill in:

```yaml
configuration:
  required:
    - {key: api_key, description: "Your API key, from Settings > API", secret: true}
  optional:
    - {key: units, description: metric or imperial, default: metric}
```

While you build, put secrets in a file `.env` and other settings in `config.yaml`, both in the project folder. Never commit `.env`. The SDK removes secret values from logs, errors and answers.

## When something fails

Throw an error that says what went wrong. The Worker reads it and can react.

```ts
throw errors.invalidInput("Unknown currency");   // the request was wrong
throw errors.notFound("No such order");          // it doesn't exist
throw errors.rateLimited("Try again later");     // too many requests
```

`ctx.fetch` does this for you when a service answers with an error. Any other error reaches the Worker only as "internal error", so nothing private leaks.

For a service that sometimes fails, try again: `await retry(() => ctx.fetch(url), { retries: 2 })`.

## Test, then publish

```bash
tapaworker test
tapaworker package
tapaworker publish --wait
```

[`@tapaworker/testing`](https://www.npmjs.com/package/@tapaworker/testing) lets you test without calling real services.

## More

- [Complete TypeScript guide](https://forge.tapaworker.in/docs/sdk-typescript): every part of `ctx`, sign-in with Google and others, workflows
- [Concepts](https://forge.tapaworker.in/docs/concepts): permissions, approvals, long jobs
- [Finished examples](https://github.com/siddharthnarela/tapaworker-sdk/tree/main/examples)
- [Troubleshooting](https://forge.tapaworker.in/docs/troubleshooting) · [Issues](https://github.com/siddharthnarela/tapaworker-sdk/issues)

Works with Node.js 20 and 22, and has TypeScript types. License: Apache-2.0
