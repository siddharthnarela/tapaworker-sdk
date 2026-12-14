import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createTarGz, readTarGz } from "../../src/lib/tar.js";
import { renderTemplate, slugify } from "../../src/commands/create.js";
import { parseTap } from "../../src/lib/unit-tests.js";
import { buildSbom } from "../../src/lib/sbom.js";
import { REPO, tmp, tw } from "../helpers.js";

describe("tar", () => {
  it("is deterministic and round-trips", () => {
    const entries = [
      { path: "b.txt", data: Buffer.from("b") },
      { path: "a/" + "x".repeat(120) + "/long.txt", data: Buffer.from("long") },
    ];
    const one = createTarGz(entries, 0);
    const two = createTarGz([...entries].reverse(), 0);
    expect(one.equals(two)).toBe(true);
    const back = readTarGz(one, gunzipSync);
    expect(back.map((e) => e.path)).toEqual(["a/" + "x".repeat(120) + "/long.txt", "b.txt"]);
    expect(back[1]!.data.toString()).toBe("b");
  });
  it("refuses unsafe member paths", () => {
    expect(() => createTarGz([{ path: "../evil", data: Buffer.from("") }], 0)).toThrow(/Invalid/);
  });
});

describe("templates", () => {
  it("slugifies names into valid ids", () => {
    expect(slugify("Weather Forecast!")).toBe("weather-forecast");
    expect(slugify("42 tools")).toBe("r-42-tools");
    expect(slugify("Café Søk")).toBe("cafe-s-k");
  });

  it("replaces only the three placeholders and keeps runtime templates and dotfiles", () => {
    const src = tmp();
    writeFileSync(join(src, "tapaworker.resource.yaml"), 'id: "{{resource_id}}"\nname: "{{resource_name}}"\nwith: {name: "{{ input.name }}"}\nx: "{{other}}"\n');
    writeFileSync(join(src, "_gitignore"), ".env\n");
    writeFileSync(join(src, ".env.example"), "k=v\n");
    const dest = tmp();
    renderTemplate(src, dest, { resource_id: "my-tool", resource_name: 'My "quoted" tool', author_name: "A" });
    const y = readFileSync(join(dest, "tapaworker.resource.yaml"), "utf8");
    expect(y).toContain('id: "my-tool"');
    expect(y).toContain('name: "My \\"quoted\\" tool"');
    expect(y).toContain("{{ input.name }}");
    expect(y).toContain("{{other}}");
    expect(existsSync(join(dest, ".gitignore"))).toBe(true);
    expect(existsSync(join(dest, ".env.example"))).toBe(true);
  });
});

describe("starter projects", () => {
  it("ask for this release of every @tapaworker package (0.4.0 asked for a CLI that was never published)", () => {
    const version = (JSON.parse(readFileSync(join(REPO, "packages/cli/package.json"), "utf8")) as { version: string }).version;
    const dir = join(REPO, "templates", "typescript");
    for (const name of readdirSync(dir)) {
      const file = join(dir, name, "package.json");
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
      const ours = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).filter(([n]) => n.startsWith("@tapaworker/"));
      expect(ours.length, name).toBe(3);
      for (const [n, range] of ours) expect(range, `${name}: ${n}`).toBe(`^${version}`);
    }
  });
});

describe("packaged Workers", () => {
  it("package puts the bundled skills' instructions into docs/", () => {
    const dir = tmp();
    writeFileSync(join(dir, "tapaworker.resource.yaml"), readFileSync(join(REPO, "spec/conformance/manifests/valid/worker-clinic-helper.yaml")));
    writeFileSync(join(dir, "README.md"), "# Clinic helper\n");
    expect(tw(["package"], { cwd: dir }).code).toBe(1); // without the file
    const missing = tw(["validate"], { cwd: dir });
    expect(missing.stdout + missing.stderr).toContain("docs/TREATMENT_FOLLOW_UP.md");
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "TREATMENT_FOLLOW_UP.md"), "# Treatment follow-up\n\n## When to use\n");
    const r = tw(["package"], { cwd: dir });
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const files = readTarGz(readFileSync(join(dir, "dist", "clinic-helper-1.0.0.tapaworker.tgz")), gunzipSync);
    expect(files.find((f) => f.path === "docs/TREATMENT_FOLLOW_UP.md")?.data.toString()).toContain("## When to use");
  });
});

describe("TAP parsing", () => {
  it("extracts failing test names and messages", () => {
    const tap = [
      "TAP version 13",
      "not ok 1 - adds numbers",
      "  ---",
      "  failureType: 'testCodeFailure'",
      "  error: |-",
      "    Expected values to be strictly equal:",
      "    1 !== 2",
      "  code: 'ERR_ASSERTION'",
      "  ...",
      "# pass 3",
      "# fail 1",
    ].join("\n");
    expect(parseTap(tap)).toEqual({ passed: 3, failed: 1, skipped: 0, failures: [{ name: "adds numbers", message: "Expected values to be strictly equal: 1 !== 2" }] });
  });
});

describe("sbom", () => {
  it("is CycloneDX 1.5 with a deterministic serial number", () => {
    const a = buildSbom({ id: "x", version: "1.0.0", license: "MIT", components: [], tool: { name: "t", version: "1" } });
    const b = buildSbom({ id: "x", version: "1.0.0", license: "MIT", components: [], tool: { name: "t", version: "1" } });
    expect(a).toEqual(b);
    expect(a).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5", metadata: { component: { name: "x", version: "1.0.0", type: "application" } } });
  });
});

describe("CLI commands", () => {
  it("prints help and version", () => {
    expect(tw(["--help"]).stdout).toContain("tapaworker create");
    expect(tw(["--version"]).stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(tw(["test", "--help"]).stdout).toContain("--action <id>");
  });

  it("returns 64 for usage errors", () => {
    expect(tw(["frobnicate"]).code).toBe(64);
  });

  it("stores tokens without printing them (file fallback, mode 600) and removes them on logout", () => {
    const config = tmp();
    const env = { TAPAWORKER_CONFIG_DIR: config };
    // Built at runtime: no secret-shaped literal in the repository.
    const token = ["twp", "0123abcd", "s".repeat(43)].join("_");
    const login = tw(["login", "--token-stdin", "--no-verify", "--json"], { env, input: token + "\n" });
    expect(login.code).toBe(0);
    expect(login.stdout + login.stderr).not.toContain(token);
    expect(login.json()).toMatchObject({ ok: true, profile: "default", store: "encrypted-file", verified: false, identity: null });
    const file = join(config, "credentials.enc.json");
    expect(readFileSync(file, "utf8")).not.toContain(token);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const who = tw(["whoami", "--offline", "--json"], { env });
    expect(who.code).toBe(0);
    expect(who.json()).toMatchObject({ token_stored: true, identity: null });
    expect(who.stdout).not.toContain(token);
    expect(tw(["logout", "--json"], { env }).json()).toMatchObject({ removed: true });
    expect(tw(["whoami", "--json"], { env }).json()).toMatchObject({ token_stored: false });
  });

  it("configures profiles and validates base URLs", () => {
    const env = { TAPAWORKER_CONFIG_DIR: tmp() };
    expect(tw(["configure", "--profile", "staging", "--base-url", "https://staging.example.com/", "--use", "--json"], { env }).json()).toMatchObject({ ok: true, base_url: "https://staging.example.com", current_profile: "staging" });
    expect(tw(["configure", "--base-url", "http://evil.example.com"], { env }).code).toBe(1);
    expect(tw(["configure", "--list", "--json"], { env }).json()).toMatchObject({ current_profile: "staging" });
  });

  it("validate reports errors with locations and exit 1", () => {
    const dir = tmp();
    writeFileSync(join(dir, "tapaworker.resource.yaml"), 'schema_version: "1.0"\nid: Bad_Id\n');
    const r = tw(["validate", "--json"], { cwd: dir });
    expect(r.code).toBe(1);
    const j = r.json<{ valid: boolean; errors: Array<{ code: string; line?: number }> }>();
    expect(j.valid).toBe(false);
    expect(j.errors.some((e) => e.line === 2)).toBe(true);
  });

  it("finds the project by walking up, and explains when there is none", () => {
    const none = tw(["inspect"], { cwd: tmp() });
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("No tapaworker.resource.yaml found");
    const dir = tmp();
    expect(tw(["create", "--name", "Walk up", "--dir", dir, "--force", "--json"]).code).toBe(0);
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    const r = tw(["inspect", "--json"], { cwd: join(dir, "src", "deep") });
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ id: "walk-up" });
  });

  it("create rejects bad input with helpful errors", () => {
    expect(tw(["create", "--name", "x y z", "--language", "rust"]).stderr).toContain("Unknown language");
    expect(tw(["create", "--name", "x y z", "--template", "nope"]).stderr).toContain("Unknown template");
    expect(tw(["create", "--id", "Bad"]).stderr).toContain("Invalid id");
    expect(tw(["create", "--list", "--json"]).json<unknown[]>().length).toBe(10);
  });
});
