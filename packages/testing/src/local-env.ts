/**
 * Local configuration for dev and tests (SPEC.md 2.5): non-secret values from config.yaml, secrets from .env,
 * then process environment variables with the same names.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

export interface LocalSettings {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  /** Where each value came from, for display (never the values themselves for secrets). */
  sources: Record<string, "config.yaml" | ".env" | "environment" | "default">;
  /** Required keys that are still missing. */
  missing: string[];
}

interface ConfigEntry {
  key: string;
  secret?: boolean;
  default?: unknown;
}

/** Parse a .env file: KEY=value, optional quotes, # comments, `export ` prefix. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = (m[2] as string).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else {
      const hash = value.indexOf(" #");
      if (hash !== -1) value = value.slice(0, hash).trim();
    }
    out[m[1] as string] = value;
  }
  return out;
}

export function readDotenv(projectDir: string): Record<string, string> {
  const file = join(projectDir, ".env");
  return existsSync(file) ? parseDotenv(readFileSync(file, "utf8")) : {};
}

export function readConfigYaml(projectDir: string): Record<string, unknown> {
  for (const name of ["config.yaml", "config.yml"]) {
    const file = join(projectDir, name);
    if (existsSync(file)) {
      const v = parseYaml(readFileSync(file, "utf8")) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    }
  }
  return {};
}

/** Collect config and secrets for the manifest's configuration entries. */
export function loadLocalSettings(
  projectDir: string,
  configuration: { required?: ConfigEntry[]; optional?: ConfigEntry[] } | undefined,
  env: NodeJS.ProcessEnv = process.env,
): LocalSettings {
  const yaml = readConfigYaml(projectDir);
  const dotenv = readDotenv(projectDir);
  const result: LocalSettings = { config: {}, secrets: {}, sources: {}, missing: [] };
  const entries = [
    ...(configuration?.required ?? []).map((e) => ({ ...e, required: true })),
    ...(configuration?.optional ?? []).map((e) => ({ ...e, required: false })),
  ];
  for (const e of entries) {
    const fromEnv = env[e.key] ?? env[e.key.toUpperCase()];
    if (e.secret) {
      const v = dotenv[e.key] ?? dotenv[e.key.toUpperCase()] ?? fromEnv;
      if (v !== undefined && v !== "") {
        result.secrets[e.key] = v;
        result.sources[e.key] = dotenv[e.key] !== undefined || dotenv[e.key.toUpperCase()] !== undefined ? ".env" : "environment";
      } else if (e.required) result.missing.push(e.key);
    } else {
      const v = yaml[e.key] ?? fromEnv;
      if (v !== undefined && v !== "") {
        result.config[e.key] = v;
        result.sources[e.key] = yaml[e.key] !== undefined ? "config.yaml" : "environment";
      } else if (e.default !== undefined) {
        result.config[e.key] = e.default;
        result.sources[e.key] = "default";
      } else if (e.required) result.missing.push(e.key);
    }
  }
  // oauth2 resources receive the platform-injected token; allow it locally from .env.
  const oauth = dotenv.oauth_access_token ?? dotenv.OAUTH_ACCESS_TOKEN ?? env.OAUTH_ACCESS_TOKEN;
  if (oauth) {
    result.secrets.oauth_access_token = oauth;
    result.sources.oauth_access_token = ".env";
  }
  return result;
}
