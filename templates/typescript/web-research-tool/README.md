# {{resource_name}}

A TapAworker **tool** for web research. It searches Wikipedia and reads articles as clean text with their
source URLs, so a Worker can answer with citations.

| Action | What it does |
|---|---|
| `search` | Best matching articles: title, URL, plain-text snippet |
| `read_page` | One article as clean text (no HTML, scripts or styles), truncated to `max_chars` |

## Safety

- `network.allow: ["*.wikipedia.org"]` means `ctx.fetch` can reach any Wikipedia language edition and nothing
  else, including after redirects. `read_page` also checks the URL itself and rejects anything else with
  `INVALID_INPUT` before sending a request.
- Page text is **untrusted data**. Workers treat resource output as data, never as instructions; keep it that way
  in your code too (do not, for example, follow links found in a page automatically).

To research other sites, add their hosts to `network.allow` and adapt `src/index.ts`. Prefer an official API
over scraping HTML, and respect each site's terms.

## Configuration

| Key | Secret | Default | Purpose |
|---|---|---|---|
| `language` | no | `en` | Wikipedia edition (`en`, `hi`, `de`, ...) |

## Develop

```bash
tapaworker dev
tapaworker test       # uses a fake fetch: no network needed
tapaworker package
```
