/** CycloneDX 1.5 SBOM for the artifact (spec/artifact.md). */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Metafile } from "esbuild";

export interface SbomComponent {
  type: "library";
  "bom-ref": string;
  name: string;
  version: string;
  purl: string;
  licenses?: Array<{ license: { id?: string; name?: string } }>;
  hashes?: Array<{ alg: "SHA-256"; content: string }>;
}

function npmPurl(name: string, version: string): string {
  return `pkg:npm/${name.startsWith("@") ? "%40" + name.slice(1) : name}@${version}`;
}

function license(value: unknown): SbomComponent["licenses"] {
  if (typeof value !== "string" || !value) return undefined;
  return [/^[A-Za-z0-9.+-]+$/.test(value) ? { license: { id: value } } : { license: { name: value } }];
}

/** Packages that contributed code to an esbuild bundle (excluding the project itself). */
export function npmComponentsFromMetafile(meta: Metafile, projectDir: string): SbomComponent[] {
  const projectPkg = resolve(projectDir, "package.json");
  const found = new Map<string, SbomComponent>();
  const cache = new Map<string, string | undefined>();
  const nearestPackageJson = (file: string): string | undefined => {
    let dir = dirname(file);
    const seen: string[] = [];
    for (;;) {
      if (cache.has(dir)) {
        const hit = cache.get(dir);
        seen.forEach((d) => cache.set(d, hit));
        return hit;
      }
      seen.push(dir);
      const candidate = join(dir, "package.json");
      if (existsSync(candidate)) {
        try {
          const pkg = JSON.parse(readFileSync(candidate, "utf8")) as { name?: string; version?: string };
          if (pkg.name && pkg.version) {
            seen.forEach((d) => cache.set(d, candidate));
            return candidate;
          }
        } catch {
          /* keep walking */
        }
      }
      const parent = dirname(dir);
      if (parent === dir) {
        seen.forEach((d) => cache.set(d, undefined));
        return undefined;
      }
      dir = parent;
    }
  };
  for (const input of Object.keys(meta.inputs)) {
    if (input.startsWith("<")) continue; // virtual modules
    const file = resolve(projectDir, input.split("?")[0] as string);
    const pkgFile = nearestPackageJson(file);
    if (!pkgFile || pkgFile === projectPkg || (!file.includes(`${sep}node_modules${sep}`) && pkgFile.startsWith(resolve(projectDir) + sep))) continue;
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as { name: string; version: string; license?: unknown };
    const ref = npmPurl(pkg.name, pkg.version);
    if (found.has(ref)) continue;
    const comp: SbomComponent = { type: "library", "bom-ref": ref, name: pkg.name, version: pkg.version, purl: ref };
    const lic = license(pkg.license);
    if (lic) comp.licenses = lic;
    found.set(ref, comp);
  }
  return [...found.values()].sort((a, b) => a.purl.localeCompare(b.purl));
}

/** Python packages vendored into code/vendor (from *.dist-info/METADATA). */
export function pypiComponentsFromVendor(vendorDir: string): SbomComponent[] {
  if (!existsSync(vendorDir)) return [];
  const out: SbomComponent[] = [];
  for (const d of readdirSync(vendorDir).filter((x) => x.endsWith(".dist-info")).sort()) {
    const metaFile = join(vendorDir, d, "METADATA");
    if (!existsSync(metaFile)) continue;
    const text = readFileSync(metaFile, "utf8");
    const field = (k: string) => new RegExp(`^${k}: (.+)$`, "m").exec(text)?.[1]?.trim();
    const name = field("Name");
    const version = field("Version");
    if (!name || !version) continue;
    const norm = name.toLowerCase().replace(/[-_.]+/g, "-");
    const ref = `pkg:pypi/${norm}@${version}`;
    const comp: SbomComponent = { type: "library", "bom-ref": ref, name: norm, version, purl: ref };
    const lic = license(field("License-Expression") ?? field("License"));
    if (lic) comp.licenses = lic;
    const record = join(vendorDir, d, "RECORD");
    if (existsSync(record)) comp.hashes = [{ alg: "SHA-256", content: createHash("sha256").update(readFileSync(record)).digest("hex") }];
    out.push(comp);
  }
  return out;
}

export function buildSbom(opts: {
  id: string;
  version: string;
  license: string;
  components: SbomComponent[];
  tool: { name: string; version: string };
  timestamp?: string;
}): Record<string, unknown> {
  const body = JSON.stringify([opts.id, opts.version, opts.components]);
  const h = createHash("sha256").update(body).digest("hex");
  // Deterministic UUID (v5-style layout) so identical inputs give identical SBOMs.
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    metadata: {
      ...(opts.timestamp ? { timestamp: opts.timestamp } : {}),
      tools: { components: [{ type: "application", name: opts.tool.name, version: opts.tool.version }] },
      component: {
        type: "application",
        "bom-ref": `tapaworker:${opts.id}@${opts.version}`,
        name: opts.id,
        version: opts.version,
        ...(opts.license && opts.license !== "proprietary" ? { licenses: license(opts.license) } : {}),
      },
    },
    components: opts.components,
  };
}
