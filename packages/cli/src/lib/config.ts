/** CLI settings: profiles with a registry base URL, stored in ~/.config/tapaworker/config.json. */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "./ui.js";

export const DEFAULT_BASE_URL = "https://api.tapaworker.in";
export const DEFAULT_PROFILE = "default";

export interface Profile {
  base_url: string;
}

export interface CliConfig {
  current_profile: string;
  profiles: Record<string, Profile>;
}

/** TAPAWORKER_CONFIG_DIR, else %APPDATA%\tapaworker (Windows), else $XDG_CONFIG_HOME/tapaworker or ~/.config/tapaworker. */
export function configDir(): string {
  if (process.env.TAPAWORKER_CONFIG_DIR) return process.env.TAPAWORKER_CONFIG_DIR;
  if (process.platform === "win32" && process.env.APPDATA) return join(process.env.APPDATA, "tapaworker");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tapaworker");
}

export function ensureConfigDir(): string {
  const dir = configDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* not supported on this file system (e.g. Windows) */
  }
  return dir;
}

const file = () => join(configDir(), "config.json");

export function readConfig(): CliConfig {
  const base: CliConfig = { current_profile: DEFAULT_PROFILE, profiles: { [DEFAULT_PROFILE]: { base_url: DEFAULT_BASE_URL } } };
  if (!existsSync(file())) return base;
  try {
    const parsed = JSON.parse(readFileSync(file(), "utf8")) as Partial<CliConfig>;
    return {
      current_profile: parsed.current_profile ?? DEFAULT_PROFILE,
      profiles: { ...base.profiles, ...(parsed.profiles ?? {}) },
    };
  } catch (err) {
    throw new CliError(`Cannot read ${file()}: ${(err as Error).message}`, { hint: "Fix or delete the file, then run `tapaworker configure` again." });
  }
}

/** Write atomically with mode 600. */
export function writePrivateFile(path: string, content: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* ignore on file systems without POSIX modes */
  }
  renameSync(tmp, path);
}

export function writeConfig(config: CliConfig): string {
  ensureConfigDir();
  writePrivateFile(file(), JSON.stringify(config, null, 2) + "\n");
  return file();
}

/** The active profile: --profile, TAPAWORKER_PROFILE, or the configured current profile. */
export function activeProfile(explicit?: string): { name: string; profile: Profile } {
  const cfg = readConfig();
  const name = explicit ?? process.env.TAPAWORKER_PROFILE ?? cfg.current_profile;
  const profile = cfg.profiles[name] ?? { base_url: DEFAULT_BASE_URL };
  return { name, profile: { ...profile, base_url: process.env.TAPAWORKER_BASE_URL ?? profile.base_url } };
}

export function validateBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(`"${raw}" is not a valid URL`, { hint: "Use a full URL such as https://api.tapaworker.in" });
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new CliError("The base URL must use https (http is allowed only for localhost)");
  }
  if (url.username || url.password) throw new CliError("Do not put credentials in the base URL; use `tapaworker login --token`.");
  return url.toString().replace(/\/$/, "");
}

export function validateProfileName(name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
    throw new CliError(`Invalid profile name "${name}"`, { hint: "Use letters, digits, - and _ (e.g. staging)." });
  }
  return name;
}
