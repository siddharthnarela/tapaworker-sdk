/**
 * Registry token storage. Tokens go to the OS keychain (macOS Keychain, Windows Credential Manager,
 * Linux Secret Service) via @napi-rs/keyring. Where no keychain is available, they go to an AES-256-GCM
 * encrypted file under the config directory (mode 600).
 *
 * The fallback key comes from TAPAWORKER_CREDENTIALS_PASSPHRASE (scrypt) when set, otherwise from a random key
 * file next to the credentials (mode 600). A key file protects against casual disclosure (backups, accidental
 * `cat`, sync tools that skip dotfiles) but not against someone who can read your whole config directory;
 * set the passphrase variable, or use a keychain, for stronger protection.
 *
 * Tokens are never printed; only a short SHA-256 fingerprint is shown.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensureConfigDir, configDir, writePrivateFile } from "./config.js";
import { CliError } from "./ui.js";

const SERVICE = "tapaworker-cli";

export type StoreKind = "keychain" | "encrypted-file" | "environment";

export interface StoredToken {
  token: string;
  store: StoreKind;
}

export function fingerprint(token: string): string {
  return "sha256:" + createHash("sha256").update(token).digest("hex").slice(0, 12);
}

export function validateToken(raw: string): string {
  const token = raw.trim();
  if (token === "") throw new CliError("The token is empty", { hint: "Create a token in the TapAworker developer portal and paste it." });
  if (/\s/.test(token)) throw new CliError("The token contains whitespace; paste it exactly as shown in the developer portal");
  if (token.length > 4096) throw new CliError("The token is too long (over 4096 characters)");
  return token;
}

type KeyringEntry = { setPassword(p: string): void; getPassword(): string | null | undefined; deletePassword(): boolean };

async function keychainEntry(profile: string): Promise<KeyringEntry | undefined> {
  if ((process.env.TAPAWORKER_KEYRING ?? "").toLowerCase() === "file") return undefined;
  try {
    const mod = (await import("@napi-rs/keyring")) as unknown as { Entry: new (service: string, account: string) => KeyringEntry };
    return new mod.Entry(SERVICE, profile);
  } catch {
    return undefined;
  }
}

// ----- encrypted file fallback -------------------------------------------------------------------------------

interface EncryptedEntry {
  iv: string;
  tag: string;
  data: string;
}
interface CredentialsFile {
  version: 1;
  kdf: "keyfile" | "scrypt";
  salt: string;
  entries: Record<string, EncryptedEntry>;
}

const credFile = () => join(configDir(), "credentials.enc.json");
const keyFile = () => join(configDir(), "credentials.key");

function readCredFile(): CredentialsFile | undefined {
  if (!existsSync(credFile())) return undefined;
  try {
    return JSON.parse(readFileSync(credFile(), "utf8")) as CredentialsFile;
  } catch {
    throw new CliError(`${credFile()} is corrupted`, { hint: "Delete it and run `tapaworker login --token` again." });
  }
}

function deriveKey(file: CredentialsFile): Buffer {
  const passphrase = process.env.TAPAWORKER_CREDENTIALS_PASSPHRASE;
  if (file.kdf === "scrypt") {
    if (!passphrase) {
      throw new CliError("The stored token is protected by a passphrase", { hint: "Set TAPAWORKER_CREDENTIALS_PASSPHRASE." });
    }
    return scryptSync(passphrase, Buffer.from(file.salt, "base64"), 32);
  }
  if (!existsSync(keyFile())) {
    ensureConfigDir();
    writePrivateFile(keyFile(), randomBytes(32).toString("base64") + "\n");
  }
  const key = Buffer.from(readFileSync(keyFile(), "utf8").trim(), "base64");
  if (key.length !== 32) throw new CliError(`${keyFile()} is not a valid key`, { hint: "Delete it and the credentials file, then log in again." });
  return key;
}

function newCredFile(): CredentialsFile {
  return {
    version: 1,
    kdf: process.env.TAPAWORKER_CREDENTIALS_PASSPHRASE ? "scrypt" : "keyfile",
    salt: randomBytes(16).toString("base64"),
    entries: {},
  };
}

function fileSet(profile: string, token: string): void {
  ensureConfigDir();
  const file = readCredFile() ?? newCredFile();
  const key = deriveKey(file);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`tapaworker:${profile}`));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  file.entries[profile] = { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  writePrivateFile(credFile(), JSON.stringify(file, null, 2) + "\n");
}

function fileGet(profile: string): string | undefined {
  const file = readCredFile();
  const entry = file?.entries[profile];
  if (!file || !entry) return undefined;
  const key = deriveKey(file);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "base64"));
    decipher.setAAD(Buffer.from(`tapaworker:${profile}`));
    decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(entry.data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new CliError("The stored token cannot be decrypted (wrong key or passphrase)", { hint: "Run `tapaworker login --token` again." });
  }
}

function fileDelete(profile: string): boolean {
  const file = readCredFile();
  if (!file || !file.entries[profile]) return false;
  delete file.entries[profile];
  if (Object.keys(file.entries).length === 0) {
    rmSync(credFile(), { force: true });
    rmSync(keyFile(), { force: true });
  } else writePrivateFile(credFile(), JSON.stringify(file, null, 2) + "\n");
  return true;
}

// ----- public API ---------------------------------------------------------------------------------------------

/** Store a token for a profile. Returns where it went. */
export async function storeToken(profile: string, token: string): Promise<Exclude<StoreKind, "environment">> {
  const entry = await keychainEntry(profile);
  if (entry) {
    try {
      entry.setPassword(token);
      fileDelete(profile); // do not leave an older copy behind
      return "keychain";
    } catch {
      /* no usable keychain (headless Linux, locked keychain): fall back */
    }
  }
  fileSet(profile, token);
  return "encrypted-file";
}

export async function readToken(profile: string): Promise<StoredToken | undefined> {
  if (process.env.TAPAWORKER_TOKEN) return { token: process.env.TAPAWORKER_TOKEN, store: "environment" };
  const entry = await keychainEntry(profile);
  if (entry) {
    try {
      const v = entry.getPassword();
      if (v) return { token: v, store: "keychain" };
    } catch {
      /* fall through to the file */
    }
  }
  const v = fileGet(profile);
  return v ? { token: v, store: "encrypted-file" } : undefined;
}

export async function deleteToken(profile: string): Promise<boolean> {
  let removed = false;
  const entry = await keychainEntry(profile);
  if (entry) {
    try {
      removed = entry.deletePassword() || removed;
    } catch {
      /* nothing stored there */
    }
  }
  return fileDelete(profile) || removed;
}

export function describeStore(kind: StoreKind): string {
  if (kind === "environment") return "the TAPAWORKER_TOKEN environment variable";
  return kind === "keychain" ? "the OS keychain" : `an encrypted file (${credFile()})`;
}
