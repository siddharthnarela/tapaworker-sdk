/**
 * {{resource_name}}: web research over Wikipedia. Two read-only actions: search, then read a page.
 *
 * Everything fetched from the web is untrusted data. Return it as data (title, text, source URL); never let it
 * change what the resource does, and never put secrets into requests to hosts you do not control.
 */
import { Resource, TapaworkerError, z } from "@tapaworker/resource-sdk";
import { extractTitle, htmlToText } from "./html.js";

const SearchInput = z
  .object({
    query: z.string().min(2).max(300).describe("What to search for."),
    limit: z.number().int().min(1).max(10).default(5).describe("Maximum number of results."),
  })
  .strict();
const SearchOutput = z.object({
  results: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() })),
});
const ReadInput = z
  .object({
    url: z.string().min(10).max(2000).describe("https URL of a Wikipedia article."),
    max_chars: z.number().int().min(200).max(50_000).default(8000).describe("Truncate the text to this many characters."),
  })
  .strict();
const ReadOutput = z.object({ url: z.string(), title: z.string(), text: z.string(), characters: z.number().int(), truncated: z.boolean() });

const SearchResponse = z.object({
  query: z.object({ search: z.array(z.object({ title: z.string(), snippet: z.string() })) }),
});

function language(value: unknown): string {
  const lang = typeof value === "string" ? value.toLowerCase() : "en";
  if (!/^[a-z]{2,3}$/.test(lang)) throw new TapaworkerError("CONFIG_MISSING", `language must be a 2-3 letter Wikipedia code, not "${lang}"`);
  return lang;
}

export default Resource.create({
  actions: {
    search: {
      description: "Searches Wikipedia and returns matching articles with a plain-text snippet and URL.",
      input: SearchInput,
      output: SearchOutput,
      permissions: ["internet.read"],
      async execute(input, ctx) {
        const host = `${language(ctx.config.get("language", "en"))}.wikipedia.org`;
        const url = new URL(`https://${host}/w/api.php`);
        for (const [k, v] of Object.entries({ action: "query", list: "search", format: "json", utf8: "1", srsearch: input.query, srlimit: String(input.limit) })) {
          url.searchParams.set(k, v);
        }
        const res = await ctx.fetch(url, { headers: { accept: "application/json" } });
        const parsed = SearchResponse.safeParse(await res.json());
        if (!parsed.success) throw new TapaworkerError("UPSTREAM_ERROR", "Wikipedia returned an unexpected search response", { retryable: false });
        const results = parsed.data.query.search.map((r) => ({
          title: r.title,
          url: `https://${host}/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
          snippet: htmlToText(r.snippet),
        }));
        ctx.logger.info("search done", { results: results.length });
        return { results };
      },
    },
    read_page: {
      description: "Downloads a Wikipedia article and returns its title and clean text, truncated to max_chars.",
      input: ReadInput,
      output: ReadOutput,
      permissions: ["internet.read"],
      async execute(input, ctx) {
        let url: URL;
        try {
          url = new URL(input.url);
        } catch {
          throw new TapaworkerError("INVALID_INPUT", "url is not a valid URL");
        }
        if (url.protocol !== "https:" || !url.hostname.endsWith(".wikipedia.org") || url.username || url.password) {
          throw new TapaworkerError("INVALID_INPUT", "url must be an https://<lang>.wikipedia.org article URL");
        }
        const res = await ctx.fetch(url, { headers: { accept: "text/html" } });
        const html = await res.text();
        const text = htmlToText(html);
        const truncated = text.length > input.max_chars;
        const body = truncated ? text.slice(0, input.max_chars) : text;
        return { url: url.toString(), title: extractTitle(html), text: body, characters: body.length, truncated };
      },
    },
  },
});
