// Turns `tapaworker inspect --json` output into GitHub step outputs (key=value lines).
// Accepts either the manifest itself or an object wrapping it under `manifest`.
import { readFileSync } from "node:fs";

const raw = JSON.parse(readFileSync(process.argv[2], "utf8"));
const m = raw && typeof raw === "object" && raw.manifest && typeof raw.manifest === "object" ? raw.manifest : raw;
const clean = (v) => String(v ?? "").replace(/[\r\n]/g, " ");
if (!m || typeof m.id !== "string" || typeof m.version !== "string") {
  console.error("::error::Could not read id and version from `tapaworker inspect --json`");
  process.exit(1);
}
const language = m.runtime?.language ?? "none";
console.log(`id=${clean(m.id)}`);
console.log(`version=${clean(m.version)}`);
console.log(`language=${clean(language)}`);
console.log(`runtime-version=${clean(m.runtime?.version)}`);
console.log(`type=${clean(m.type)}`);
