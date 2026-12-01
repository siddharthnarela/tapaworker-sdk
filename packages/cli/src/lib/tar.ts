/**
 * Deterministic tar.gz writer (spec/artifact.md): POSIX ustar, regular files only, sorted paths, mode 0644,
 * owner 0:0, fixed mtime, gzip header without timestamp. Same input, same bytes.
 */
import { gzipSync } from "node:zlib";

export interface TarEntry {
  path: string;
  data: Buffer;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0") + "\0";
}

function splitPath(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: "" };
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== "/") continue;
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100 && name.length > 0) return { name, prefix };
  }
  throw new Error(`Path too long for the artifact format: ${path}`);
}

function header(path: string, size: number, mtime: number): Buffer {
  const h = Buffer.alloc(512, 0);
  const { name, prefix } = splitPath(path);
  h.write(name, 0, 100, "utf8");
  h.write(octal(0o644, 8), 100, "ascii");
  h.write(octal(0, 8), 108, "ascii");
  h.write(octal(0, 8), 116, "ascii");
  h.write(octal(size, 12), 124, "ascii");
  h.write(octal(mtime, 12), 136, "ascii");
  h.write("        ", 148, "ascii"); // checksum placeholder
  h.write("0", 156, "ascii");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  h.write("root", 265, "ascii");
  h.write("root", 297, "ascii");
  h.write(octal(0, 8), 329, "ascii");
  h.write(octal(0, 8), 337, "ascii");
  h.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(octal(sum, 7) + " ", 148, "ascii");
  return h;
}

export function validateMemberPath(path: string): void {
  if (path.startsWith("/") || path.includes("\\") || path.split("/").some((p) => p === ".." || p === "." || p === "")) {
    throw new Error(`Invalid artifact member path: ${path}`);
  }
}

export function createTarGz(entries: TarEntry[], mtimeSeconds: number): Buffer {
  const sorted = [...entries].sort((a, b) => (Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))));
  const parts: Buffer[] = [];
  for (const e of sorted) {
    validateMemberPath(e.path);
    parts.push(header(e.path, e.data.length, mtimeSeconds), e.data);
    const pad = (512 - (e.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  const gz = gzipSync(Buffer.concat(parts), { level: 9 });
  gz[9] = 3; // OS byte: Unix, whatever platform built it
  return gz;
}

/** Read back a tar.gz produced by createTarGz (used by tests and `tapaworker inspect` of artifacts). */
export function readTarGz(buf: Buffer, gunzip: (b: Buffer) => Buffer): TarEntry[] {
  const tar = gunzip(buf);
  const out: TarEntry[] = [];
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (s: number, l: number) => h.subarray(s, s + l).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 12).trim() || "0", 8);
    const prefix = str(345, 155);
    const path = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    out.push({ path, data: Buffer.from(tar.subarray(off + 512, off + 512 + size)) });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
