// Static checks for the GitHub workflows and the composite action:
//  - every file parses as YAML and has the expected top-level keys;
//  - every third-party `uses:` is pinned to a full commit SHA (local ./ paths and our own action are exempt);
//  - no workflow embeds a token or password literal; publishing relies on OIDC (id-token: write).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const files = [
  ...readdirSync(join(ROOT, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(ROOT, ".github/workflows", f)),
  join(ROOT, "actions/resource-action/action.yml"),
  ...["typescript", "python"].map((l) => join(ROOT, "repo-templates/_overlay", l, ".github/workflows/tapaworker.yml")),
];
const problems = [];
const SHA = /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/;

function walk(node, file) {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, file));
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node)) {
    if (k === "uses" && typeof v === "string" && !v.startsWith("./") && !v.startsWith("siddharthnarela/tapaworker-sdk/actions/resource-action@") && !SHA.test(v)) {
      problems.push(`${file}: "${v}" is not pinned to a commit SHA`);
    }
    walk(v, file);
  }
}

for (const f of files) {
  const rel = relative(ROOT, f);
  const text = readFileSync(f, "utf8");
  let doc;
  try {
    doc = parse(text);
  } catch (e) {
    problems.push(`${rel}: invalid YAML: ${e.message}`);
    continue;
  }
  if (rel.endsWith("action.yml")) {
    if (doc.runs?.using !== "composite" || !Array.isArray(doc.runs.steps)) problems.push(`${rel}: expected a composite action with steps`);
    for (const s of doc.runs?.steps ?? []) if (s.run && !s.shell) problems.push(`${rel}: step "${s.name}" has run but no shell`);
  } else if (!doc.on || !doc.jobs) {
    problems.push(`${rel}: a workflow needs "on" and "jobs"`);
  }
  walk(doc, rel);
  if (/(?:_TOKEN|PASSWORD|API_KEY)\s*:\s*["']?[A-Za-z0-9_-]{16,}/.test(text)) problems.push(`${rel}: looks like a hard-coded credential`);
}

const release = parse(readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8"));
for (const job of ["publish-npm", "publish-pypi"]) {
  const j = release.jobs?.[job];
  if (j?.permissions?.["id-token"] !== "write") problems.push(`release.yml: ${job} needs permissions.id-token: write`);
  if ((j?.environment?.name ?? j?.environment) !== "release") problems.push(`release.yml: ${job} must run in the "release" environment`);
}
if (!/npm publish[^\n]*--provenance/.test(readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8"))) problems.push("release.yml: npm publish must use --provenance");

if (problems.length) {
  console.error(`Workflow checks failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Checked ${files.length} workflow/action files.`);
