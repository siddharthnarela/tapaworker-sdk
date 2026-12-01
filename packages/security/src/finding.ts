import { createHash } from "node:crypto";
import type { Finding } from "./types.js";

export type FindingInput = Omit<Finding, "fingerprint"> & {
  /** The matched text. Hashed into the fingerprint, never stored. */
  matched: string;
};

/**
 * Fingerprints ignore line numbers so an allowlist entry survives unrelated edits:
 * sha256(rule \0 file \0 matched text), first 16 hex characters.
 */
export function fingerprint(rule: string, file: string | undefined, matched: string): string {
  return createHash("sha256").update(`${rule}\0${file ?? ""}\0${matched}`).digest("hex").slice(0, 16);
}

export function finding(input: FindingInput): Finding {
  const { matched, ...rest } = input;
  const out: Finding = { ...rest, fingerprint: fingerprint(input.rule, input.file, matched) };
  for (const k of Object.keys(out) as Array<keyof Finding>) if (out[k] === undefined) delete out[k];
  return out;
}
