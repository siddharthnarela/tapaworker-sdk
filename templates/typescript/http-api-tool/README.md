# {{resource_name}}

A TapAworker **tool** that calls one public JSON API, [Open-Meteo](https://open-meteo.com), to return the
current weather for a location. It shows the pattern for any HTTP API tool:

- `permissions: [internet.read]` on the action and the resource (GET/HEAD/OPTIONS only);
- `network.allow: [api.open-meteo.com]`: `ctx.fetch` refuses every other host, plain `http`, and redirects
  to hosts outside the list;
- upstream JSON is validated with zod before use, and transient failures are retried with `retry()`.

## Actions

| Action | What it does |
|---|---|
| `get_current_weather` | Temperature, wind and conditions at a latitude/longitude |

## Configuration

| Key | Secret | Default | Purpose |
|---|---|---|---|
| `default_units` | no | `metric` | Units when the caller does not choose (`metric` or `imperial`) |

Locally, non-secret values come from `config.yaml` (copy `config.example.yaml`).

## Develop

```bash
tapaworker dev        # playground at http://localhost:4799 (makes real requests to Open-Meteo)
tapaworker test       # unit tests use a fake fetch: no network needed
tapaworker package
```

To call a different API: change the host in `network.allow`, the URL in `src/index.ts`, and the schemas.
Use `internet.write` (and `side_effects: external`) only for actions that POST/PUT/PATCH/DELETE.
