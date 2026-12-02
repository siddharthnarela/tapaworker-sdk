# @tapaworker/resource-sdk

Build TapAworker resources in TypeScript.

```ts
import { Resource, z } from "@tapaworker/resource-sdk";

export default Resource.create({
  actions: {
    get_weather: {
      description: "Current weather for a city",
      input: z.object({ latitude: z.number(), longitude: z.number() }),
      output: z.object({ temperature: z.number() }),
      permissions: ["internet.read"],
      async execute(input, ctx) {            // input is typed from the zod schema
        const res = await ctx.fetch(`https://api.open-meteo.com/v1/forecast?latitude=${input.latitude}&longitude=${input.longitude}&current=temperature_2m`);
        const data = (await res.json()) as { current: { temperature_2m: number } };
        ctx.logger.info("fetched");
        return { temperature: data.current.temperature_2m };   // checked against the output type
      },
    },
  },
});
```

`ctx` gives `workspaceId`, `workerId`, `permissions`, `deadline`/`remainingMs()`, `signal`, `config.get/require`,
`secrets.get/require` (redacted everywhere), a structured `logger`, `fetch` (enforces `network.allow`, https,
`internet.*` permissions, every redirect hop; maps HTTP errors to codes), and the platform capabilities
`knowledge` (search, addDocument, deleteDocument), `crm` (contacts.search/get/upsert, notes.create), `email.send`,
`calendar` (availability, bookings.create/cancel) and `resources.invoke`, each checking its permission locally before
calling the platform gateway (SPEC.md §3.4; the runtime wires it with `createGatewayServices({ url, proxyUrl, token })`,
also exported from `@tapaworker/resource-sdk/platform`). Throw `TapaworkerError` / `errors.*`; anything else becomes `INTERNAL`. Helpers: `retry`,
`withTimeout`, `jsonSchema<T>()`.

The SDK implements `tapaworker.invoke/1` exactly as SPEC.md §3.1 (including the workflow engine for `steps`).
`tapaworker-runner --project <dir> [--bundle file.mjs]` is the local runner protocol (one JSON request on stdin,
one response on stdout, logs on stderr).
