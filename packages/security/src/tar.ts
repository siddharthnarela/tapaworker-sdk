import { gunzipSync } from "node:zlib";

/**
 * Minimal in-memory reader for `.tgz` artifacts (ustar, GNU long names, pax `path`).
 * Nothing is written to disk, so a hostile archive cannot escape via `../` paths or symlinks:
 * entries with absolute or parent-relative paths are reported, not followed.
 */
export interface TarEntry {
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  data: Buffer;
  linkName?: string;
}

const MAX_UNPACKED = 200 * 1024 * 1024;

function readString(buf: Buffer, off: number, len: number): string {
  const slice = buf.subarray(off, off + len);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? len : nul).toString("utf8");
}

function readOctal(buf: Buffer, off: number, len: number): number {
  const s = readString(buf, off, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const text = data.toString("utf8");
  while (i < text.length) {
    const sp = text.indexOf(" ", i);
    if (sp === -1) break;
    const len = parseInt(text.slice(i, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(sp + 1, i + len - 1);
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

export function readTgz(gz: Buffer): TarEntry[] {
  const buf = gunzipSync(gz, { maxOutputLength: MAX_UNPACKED });
  const entries: TarEntry[] = [];
  let off = 0;
  let longName: string | undefined;
  let pax: Record<string, string> = {};
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = readString(header, 0, 100);
    const size = readOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156] ?? 48);
    const linkName = readString(header, 157, 100);
    const magic = readString(header, 257, 6);
    const prefix = magic.startsWith("ustar") ? readString(header, 345, 155) : "";
    const dataStart = off + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === "L") { longName = readString(data, 0, data.length); continue; }
    if (typeflag === "x") { pax = parsePax(data); continue; }
    if (typeflag === "g") continue;

    let path = pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    longName = undefined;
    pax = {};
    path = path.replace(/\\/g, "/");
    const type = typeflag === "0" || typeflag === "\0" || typeflag === "7" ? "file"
      : typeflag === "5" ? "dir"
      : typeflag === "2" ? "symlink"
      : "other";
    entries.push({ path, type, data: Buffer.from(data), ...(type === "symlink" ? { linkName } : {}) });
  }
  return entries;
}

/** Strip a leading `./` or `package/` style root, return undefined for unsafe paths. */
export function safeEntryPath(p: string): string | undefined {
  const clean = p.replace(/^\.\//, "");
  if (clean.startsWith("/") || /^[A-Za-z]:/.test(clean)) return undefined;
  if (clean.split("/").includes("..")) return undefined;
  return clean;
}
