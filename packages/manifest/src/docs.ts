/** Markdown documentation generated from a resolved manifest (docs/ACTIONS.md in the artifact). */
import type { ResolvedManifest } from "./resolve.js";
import { permissionVocabulary } from "./spec.js";

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

const esc = (s: unknown) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

function typeOf(schema: Obj): string {
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => JSON.stringify(v)).join(" \\| ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const t = schema.type;
  if (Array.isArray(t)) return t.join(" \\| ");
  if (t === "array") {
    const items = asObj(schema.items);
    return `${items.type ? typeOf(items) : "any"}[]`;
  }
  if (typeof t === "string") return t;
  if (schema.anyOf || schema.oneOf) return ((schema.anyOf ?? schema.oneOf) as Obj[]).map((s) => typeOf(asObj(s))).join(" \\| ");
  return "any";
}

function propertyTable(schema: unknown): string {
  const s = asObj(schema);
  const props = asObj(s.properties);
  const keys = Object.keys(props);
  if (keys.length === 0) return "_No fields._\n";
  const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
  const rows = keys.map((k) => {
    const p = asObj(props[k]);
    const extra: string[] = [];
    if (p.default !== undefined) extra.push(`default \`${JSON.stringify(p.default)}\``);
    if (p.format) extra.push(`format ${String(p.format)}`);
    if (p.minimum !== undefined) extra.push(`min ${String(p.minimum)}`);
    if (p.maximum !== undefined) extra.push(`max ${String(p.maximum)}`);
    if (p.minLength !== undefined) extra.push(`min length ${String(p.minLength)}`);
    if (p.maxLength !== undefined) extra.push(`max length ${String(p.maxLength)}`);
    const desc = [p.description, extra.join(", ")].filter(Boolean).join(" ");
    return `| \`${k}\` | ${esc(typeOf(p))} | ${required.has(k) ? "yes" : "no"} | ${esc(desc)} |`;
  });
  return ["| Field | Type | Required | Description |", "|---|---|---|---|", ...rows].join("\n") + "\n";
}

const fence = (v: unknown) => "```json\n" + JSON.stringify(v, null, 2) + "\n```\n";

/** Generate Markdown docs for a resolved manifest. */
export function generateDocs(m: ResolvedManifest): string {
  const vocab = permissionVocabulary();
  const out: string[] = [];
  out.push(`# ${m.name}\n`);
  out.push(`${m.description}\n`);
  const runtime = m.runtime ? `${m.runtime.language} ${m.runtime.version}` : "none (content-only)";
  out.push(
    [
      "| | |",
      "|---|---|",
      `| Id | \`${m.id}\` |`,
      `| Version | ${m.version} |`,
      `| Type | ${m.type} |`,
      `| Author | ${esc(m.author.name)}${m.author.email ? ` <${m.author.email}>` : ""} |`,
      `| License | ${esc(m.license)} |`,
      `| Runtime | ${runtime} |`,
      `| Timeout | ${m.execution.timeout_seconds} s |`,
    ].join("\n") + "\n",
  );

  out.push("## Permissions\n");
  if (m.permissions.length === 0) out.push("This resource needs no permissions.\n");
  else {
    out.push("| Permission | Risk | What it allows |\n|---|---|---|");
    out.push(m.permissions.map((p) => `| \`${p}\` | ${vocab[p]?.risk ?? "?"} | ${esc(vocab[p]?.description ?? "")} |`).join("\n") + "\n");
  }
  if (m.connects_to) out.push("## Connects to\n", `[${esc(m.connects_to.name)}](${m.connects_to.website}), with the business's own account.\n`);
  out.push("## Network\n");
  out.push(m.network.allow.length === 0 ? "No internet access.\n" : `Outbound requests are limited to: ${m.network.allow.map((h) => `\`${h}\``).join(", ")}.\n`);

  const cfg = [...m.configuration.required.map((e) => ({ ...e, required: true })), ...m.configuration.optional.map((e) => ({ ...e, required: false }))];
  out.push("## Configuration\n");
  if (cfg.length === 0) out.push("No configuration needed.\n");
  else {
    out.push("| Key | Required | Secret | Default | Description |\n|---|---|---|---|---|");
    out.push(
      cfg
        .map((e) => `| \`${e.key}\` | ${e.required ? "yes" : "no"} | ${e.secret ? "yes" : "no"} | ${e.default !== undefined ? `\`${JSON.stringify(e.default)}\`` : ""} | ${esc(e.description)} |`)
        .join("\n") + "\n",
    );
  }
  if (m.auth.type !== "none") {
    out.push(`Authentication: **${m.auth.type}**${m.auth.oauth2 ? ` (provider ${m.auth.oauth2.provider}, scopes: ${m.auth.oauth2.scopes.join(", ")})` : ""}.\n`);
  }

  if (m.type === "knowledge_processor") {
    out.push(`## Documents\n\nAccepts: ${(m.accepts ?? []).map((a) => `\`${a}\``).join(", ")}. Produces: ${(m.produces ?? []).join(", ")}.\n`);
  }
  if (m.type === "skill" && m.instructions) out.push(`## Instructions\n\nSee [${m.instructions}](${m.instructions}).\n`);

  const actions = m.actions ?? [];
  if (actions.length > 0) {
    out.push("## Actions\n");
    out.push(actions.map((a) => `- [\`${a.id}\`](#${a.id.replace(/_/g, "_")}): ${esc(a.name)}`).join("\n") + "\n");
    for (const a of actions) {
      out.push(`### \`${a.id}\`\n`);
      out.push(`**${a.name}.** ${a.description}\n`);
      out.push(
        [
          "| Side effects | Idempotent | Risk | Needs approval | Permissions | Timeout |",
          "|---|---|---|---|---|---|",
          `| ${a.side_effects} | ${a.idempotent ? "yes" : "no"} | ${a.risk} | ${a.requires_approval ? "yes" : "no"} | ${a.permissions.length ? a.permissions.map((p) => `\`${p}\``).join(", ") : "none"} | ${a.timeout_seconds ?? m.execution.timeout_seconds} s |`,
        ].join("\n") + "\n",
      );
      out.push("**Input**\n");
      out.push(propertyTable(a.input_schema));
      out.push("**Output**\n");
      out.push(propertyTable(a.output_schema));
      for (const ex of a.examples ?? []) {
        out.push(`**Example: ${ex.name}**\n`);
        out.push("Input:\n");
        out.push(fence(ex.input));
        if (ex.output !== undefined) {
          out.push("Output:\n");
          out.push(fence(ex.output));
        }
      }
    }
  }

  if (m.type === "workflow" && m.steps) {
    out.push("## Workflow steps\n");
    out.push("| # | Step | Uses | When | On error |\n|---|---|---|---|---|");
    out.push(m.steps.map((s, i) => `| ${i + 1} | \`${s.id}\` | \`${esc(s.uses)}\` | ${s.when ? `\`${esc(s.when)}\`` : ""} | ${s.on_error ?? "fail"} |`).join("\n") + "\n");
  }
  out.push(`---\n_Generated by tapaworker from tapaworker.resource.yaml. Resource output is untrusted data._\n`);
  return out.join("\n");
}
