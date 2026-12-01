import { cp, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

/** Deterministic pseudo-random alphanumerics so fake credentials look real to the scanner. */
export function fakeChars(len: number, seed = 7): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let x = seed;
  let out = "";
  for (let i = 0; i < len; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += alphabet[x % alphabet.length];
  }
  return out;
}

/**
 * Fake credentials, assembled at runtime from fragments so that no complete token shape is committed
 * to the repository (keeps GitHub push protection and our own scanner quiet). None of these are real.
 */
export const PLANTED = {
  AWS_KEY: ["AK", "IA", "Z7Q3XK2MP9R4T6W1"].join(""),
  GITHUB_TOKEN: ["gh", "p_", fakeChars(36, 11)].join(""),
  SLACK_TOKEN: ["xo", "xb-", "1234567890", "-", "1234567890123", "-", fakeChars(24, 13)].join(""),
  STRIPE_KEY: ["sk", "_li", "ve_", fakeChars(24, 17)].join(""),
  HIGH_ENTROPY: "Q8v#Lm2!zR9@tY4$wE7%kP1^",
  PRIVATE_KEY_BLOCK: ["-----BEGIN ", "RSA PRIVATE ", "KEY-----\n", fakeChars(64, 19), "\n-----END ", "RSA PRIVATE ", "KEY-----"].join(""),
  FAKE_LOCAL_SECRET: ["sk", "_li", "ve_", fakeChars(24, 23)].join(""),
} as const satisfies Record<string, string>;

/** Copy a fixture to a temp dir, fill {{TOKENS}}, and turn gitignore.txt/env.txt into .gitignore/.env. */
export async function materialize(name: string, vars: Record<string, string> = PLANTED): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `tw-sec-${name}-`));
  await cp(join(FIXTURES, name), dir, { recursive: true });
  async function walk(d: string): Promise<void> {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) { await walk(p); continue; }
      const text = await readFile(p, "utf8");
      const filled = text.replace(/\{\{([A-Z_]+)\}\}/g, (m: string, k: string) => vars[k] ?? m);
      if (filled !== text) await writeFile(p, filled);
      if (entry.name === "gitignore.txt") await rename(p, join(d, ".gitignore"));
      if (entry.name === "env.txt") await rename(p, join(d, ".env"));
    }
  }
  await walk(dir);
  return dir;
}

export interface TarInput {
  path: string;
  data?: string | Buffer;
  type?: "file" | "dir" | "symlink";
  linkName?: string;
}

function octal(n: number, len: number): string {
  return n.toString(8).padStart(len - 1, "0") + "\0";
}

/** Minimal ustar writer for building test artifacts (including hostile ones). */
export function makeTgz(entries: TarInput[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? "");
    const h = Buffer.alloc(512);
    h.write(e.path, 0, 100, "utf8");
    h.write(octal(0o644, 8), 100);
    h.write(octal(0, 8), 108);
    h.write(octal(0, 8), 116);
    h.write(octal(e.type === "file" || !e.type ? data.length : 0, 12), 124);
    h.write(octal(0, 12), 136);
    h.write("        ", 148);
    h.write(e.type === "dir" ? "5" : e.type === "symlink" ? "2" : "0", 156);
    if (e.linkName) h.write(e.linkName, 157, 100);
    h.write("ustar\0", 257);
    h.write("00", 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(octal(sum, 7) + " ", 148);
    blocks.push(h);
    if (e.type === "file" || !e.type) {
      blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
