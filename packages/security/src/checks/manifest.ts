import { CODE, lineAt, lineCol, maskJs, maskPy } from "../lexer.js";
import { finding } from "../finding.js";
import { isSourceFor } from "../files.js";
import { PERMISSIONS } from "../vocabulary.generated.js";
import type { Finding, ScanContext, Severity } from "../types.js";

const RISK_ORDER = { low: 0, medium: 1, high: 2 } as const;
const EFFECT_ORDER = { none: 0, read: 1, write: 2, external: 3 } as const;
type Risk = keyof typeof RISK_ORDER;
type Effect = keyof typeof EFFECT_ORDER;

/**
 * Wildcards over these suffixes let anyone who can register a subdomain receive the resource's traffic:
 * public suffixes and shared hosting / tunnelling domains.
 */
const SHARED_SUFFIXES = [
  "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.in", "net.in", "org.in", "co.nz", "co.jp", "com.br", "com.cn", "com.sg", "co.za",
  "amazonaws.com", "cloudfront.net", "herokuapp.com", "vercel.app", "netlify.app", "github.io", "githubusercontent.com", "gitlab.io",
  "pages.dev", "workers.dev", "appspot.com", "web.app", "firebaseapp.com", "azurewebsites.net", "blob.core.windows.net", "cloudapp.net",
  "ngrok.io", "ngrok-free.app", "ngrok.app", "trycloudflare.com", "loca.lt", "repl.co", "glitch.me", "onrender.com", "fly.dev", "railway.app",
  "s3.amazonaws.com", "storage.googleapis.com", "r2.dev", "pipedream.net", "webhook.site", "requestbin.com", "burpcollaborator.net", "oast.fun", "interact.sh",
];
/** Hosts that point at cloud metadata or private networks. */
const INTERNAL_HOST = /(^|\.)(localhost|internal|local|localdomain|metadata\.google\.internal|home\.arpa)$|^(\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$|^169\.254\./i;

const SECRET_KEY_NAME = /(key|token|secret|passw|pwd|credential|private|signature|cert)/i;

const RECEIVER = String.raw`(?:\bctx|\bcontext|\bself\s*\.\s*ctx|\bthis\s*\.\s*ctx)`;
const ACCESSOR = String.raw`(config|secrets?|configuration|require_?[Cc]onfig|require_?[Ss]ecret|get_?[Cc]onfig|get_?[Ss]ecret)`;
const CONFIG_CALL = new RegExp(String.raw`${RECEIVER}\s*\.\s*${ACCESSOR}\s*(?:\.\s*(?:get|require|has|get_or|value)\s*\(\s*|\[\s*|\(\s*)[rbuf]*(["'\`])([A-Za-z][\w]*)\2`, "g");
const CONFIG_DOT = new RegExp(String.raw`${RECEIVER}\s*\.\s*(config|secrets)\s*\.\s*([A-Za-z_][\w]*)\b(?!\s*\()`, "g");
// TypeScript: ctx.fetch("https://host/..."); Python: ctx.fetch("https://host/...", method="POST") / ctx.fetch_sync(...).
// A leading method argument ("GET", url) is tolerated too.
const CTX_FETCH = new RegExp(String.raw`${RECEIVER}\s*\.\s*fetch(?:_sync)?\s*\(\s*(?:[rbuf]*["'][A-Za-z]+["']\s*,\s*)?(?:url\s*=\s*)?[rbuf]*(["'\`])(https?:\/\/[^"'\`\s/]+)`, "g");
const CTX_FETCH_ANY = new RegExp(String.raw`${RECEIVER}\s*\.\s*(?:fetch|fetch_sync|http)\b|(?<![\w$.])fetch\s*\(`, "g");

interface ConfigEntryLike { key?: unknown; secret?: unknown; [k: string]: unknown }
interface ActionLike {
  id?: unknown; permissions?: unknown; side_effects?: unknown; risk?: unknown; requires_approval?: unknown; [k: string]: unknown;
}

function asArray<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

export function configEntries(manifest: ScanContext["manifest"]): Array<{ key: string; secret: boolean; required: boolean }> {
  const cfg = manifest?.configuration as { required?: unknown; optional?: unknown } | undefined;
  const out: Array<{ key: string; secret: boolean; required: boolean }> = [];
  for (const [list, required] of [[cfg?.required, true], [cfg?.optional, false]] as const) {
    for (const e of asArray<ConfigEntryLike>(list)) {
      if (e && typeof e.key === "string") out.push({ key: e.key, secret: e.secret === true, required });
    }
  }
  // oauth2: the platform injects the access token as a secret.
  const auth = manifest?.auth as { type?: unknown } | undefined;
  if (auth?.type === "oauth2") out.push({ key: "oauth_access_token", secret: true, required: true });
  return out;
}

export function hostAllowed(host: string, allow: string[]): boolean {
  const h = host.toLowerCase().replace(/:\d+$/, "");
  return allow.some((a) => {
    const p = a.toLowerCase();
    if (p.startsWith("*.")) return h.endsWith(p.slice(1)) && h !== p.slice(2);
    return h === p;
  });
}

export function scanManifest(ctx: ScanContext): Finding[] {
  const out: Finding[] = [];
  const mf = ctx.manifestFile ?? "tapaworker.resource.yaml";
  const text = ctx.manifestText ?? "";
  /** Locate `needle` in the manifest text for a line number (best effort). */
  const where = (needle: string | undefined) => {
    if (!needle || !text) return {};
    const idx = text.indexOf(needle);
    return idx === -1 ? {} : { line: lineCol(text, idx).line };
  };
  const add = (rule: string, severity: Severity, message: string, remediation: string, matched: string, needle?: string, file = mf) =>
    out.push(finding({ rule, check: "manifest", severity, message, remediation, file, ...where(needle), matched }));

  const m = ctx.manifest;
  if (!m) {
    add("manifest.missing", "block", "No resource manifest found, so permissions and network access cannot be reviewed",
      "Add tapaworker.resource.yaml (`tapaworker create` scaffolds one), or point the scanner at the project root.", "missing");
    return out;
  }

  const topPerms = asArray(m.permissions).filter((p): p is string => typeof p === "string");
  const actions = asArray<ActionLike>(m.actions).filter((a) => a && typeof a === "object");
  const allPerms = new Set<string>(topPerms);
  for (const a of actions) for (const p of asArray(a.permissions)) if (typeof p === "string") allPerms.add(p);

  // Permissions vs. vocabulary and risk.
  for (const p of allPerms) {
    const info = PERMISSIONS[p];
    if (!info) {
      add("manifest.unknown-permission", "block", `Permission \`${p}\` is not in the TapAworker vocabulary`,
        "Use a permission from spec/permissions.yaml.", p, p);
    } else if (info.risk === "high") {
      add("manifest.high-risk-permission", "info", `Requests high-risk permission \`${p}\`; reviewers and workspace admins will be asked to confirm it`,
        "Keep it only if an action really needs it.", p, p);
    }
  }
  const used = new Set<string>();
  for (const a of actions) for (const p of asArray(a.permissions)) if (typeof p === "string") used.add(p);
  for (const p of topPerms) {
    if (actions.length && !used.has(p)) {
      add("manifest.unused-permission", "warn", `Permission \`${p}\` is requested but no action declares it`,
        "Remove it (least privilege): the top-level list must be the union of the actions' permissions.", p, p);
    }
  }

  // Network allowlist.
  const allow = ctx.networkAllow;
  const hasInternet = [...allPerms].some((p) => p.startsWith("internet."));
  const internetWrite = allPerms.has("internet.write");
  for (const host of allow) {
    if (host === "*" || host === "*.*") {
      add("manifest.network-wildcard-all", "block", "network.allow contains a bare wildcard: the resource could reach any host",
        "List the exact hosts the resource calls.", host, host);
      continue;
    }
    if (/^[a-z]+:\/\//i.test(host) || /:\d+$/.test(host) || /\//.test(host)) {
      add("manifest.network-invalid-entry", "block", `network.allow entry \`${host}\` must be a bare hostname (no scheme, port or path)`,
        "Write the hostname only, e.g. api.example.com.", host, host);
      continue;
    }
    const bare = host.replace(/^\*\./, "");
    if (INTERNAL_HOST.test(bare) || INTERNAL_HOST.test(host)) {
      add("manifest.network-internal-host", "block", `network.allow entry \`${host}\` points at a private, local or cloud-metadata address`,
        "Resources may only call public hosts. Remove the entry.", host, host);
      continue;
    }
    if (host.startsWith("*.")) {
      if (SHARED_SUFFIXES.includes(bare)) {
        add("manifest.network-wildcard-shared", "block", `network.allow wildcard \`${host}\` covers a public suffix or shared hosting domain anyone can register under`,
          "Allow the exact hostname you call instead.", host, host);
      } else {
        add("manifest.network-wildcard", internetWrite ? "warn" : "info",
          `network.allow wildcard \`${host}\` matches every subdomain${internetWrite ? " and the resource can send data (internet.write)" : ""}`,
          "Prefer exact hostnames; keep a wildcard only when the subdomain varies per customer.", host, host);
      }
    }
  }
  if (hasInternet && allow.length === 0) {
    add("manifest.internet-without-allowlist", "block", "An internet.* permission is requested but network.allow is empty, so every request will be denied",
      "List the hosts the resource calls under network.allow.", "internet-no-allow", "internet.");
  }
  if (!hasInternet && allow.length > 0) {
    add("manifest.allowlist-without-permission", "warn", "network.allow lists hosts but no action requests internet.read or internet.write",
      "Add internet.read (GET) or internet.write (any method) to the actions that call out, or remove the allow list.", "allow-no-internet", "allow");
  }

  // Actions: approval, risk and side effects vs. their permissions.
  for (const a of actions) {
    const id = typeof a.id === "string" ? a.id : "?";
    const perms = asArray(a.permissions).filter((p): p is string => typeof p === "string");
    const infos = perms.map((p) => ({ p, info: PERMISSIONS[p] })).filter((x) => x.info);
    const maxPermRisk: Risk = infos.reduce<Risk>((acc, x) => (RISK_ORDER[x.info!.risk] > RISK_ORDER[acc] ? x.info!.risk : acc), "low");
    const maxPermEffect: Effect = infos.reduce<Effect>((acc, x) => (EFFECT_ORDER[x.info!.effect] > EFFECT_ORDER[acc] ? x.info!.effect : acc), "none");
    const declaredRisk = (typeof a.risk === "string" && a.risk in RISK_ORDER ? a.risk : "low") as Risk;
    const declaredEffect = (typeof a.side_effects === "string" && a.side_effects in EFFECT_ORDER ? a.side_effects : "none") as Effect;
    const effect: Effect = EFFECT_ORDER[maxPermEffect] > EFFECT_ORDER[declaredEffect] ? maxPermEffect : declaredEffect;
    const approval = a.requires_approval === true;
    const needle = `id: ${id}`;

    if (RISK_ORDER[maxPermRisk] > RISK_ORDER[declaredRisk]) {
      add("manifest.risk-understated", "warn", `Action \`${id}\` declares risk ${declaredRisk} but uses ${maxPermRisk}-risk permissions (${infos.filter((x) => x.info!.risk === maxPermRisk).map((x) => x.p).join(", ")})`,
        `Set risk: ${maxPermRisk} on the action.`, `${id}:risk`, needle);
    }
    if (EFFECT_ORDER[maxPermEffect] > EFFECT_ORDER[declaredEffect]) {
      add("manifest.side-effects-understated", "warn", `Action \`${id}\` declares side_effects ${declaredEffect} but its permissions imply ${maxPermEffect}`,
        `Set side_effects: ${maxPermEffect} on the action.`, `${id}:effect`, needle);
    }
    // Block: the action declares risk high, or holds a high-risk permission that writes or acts on people directly
    // (email.send, messaging.send, database.write, ...). internet.write is the generic transport of every API
    // integration, so on its own it only earns a recommendation below; the spec leaves that call to the author.
    const dangerous = infos.filter((x) => x.p !== "internet.write" && x.info!.risk === "high" && x.info!.effect !== "read").map((x) => x.p);
    if (!approval && (effect === "write" || effect === "external") && (declaredRisk === "high" || dangerous.length > 0)) {
      add("manifest.approval-missing", "block",
        `High-risk action \`${id}\` (${effect}${dangerous.length ? `, ${dangerous.join(", ")}` : ""}) does not set requires_approval: true`,
        "Set requires_approval: true so a person approves each call, or reduce what the action can do.", `${id}:approval`, needle);
    } else if (!approval && effect === "external") {
      add("manifest.approval-recommended", "warn", `Action \`${id}\` acts in the outside world (side_effects external) without human approval`,
        "Consider requires_approval: true; reviewers will ask why it is safe to run unattended.", `${id}:approval`, needle);
    }
  }

  // Configuration: secrets must be marked as secrets.
  const entries = configEntries(m);
  for (const e of entries) {
    if (!e.secret && SECRET_KEY_NAME.test(e.key) && !/(_id|_url|_name|_region|_env|keyword)$/i.test(e.key)) {
      add("manifest.secret-not-marked", "block", `Configuration key \`${e.key}\` looks like a credential but is not marked secret: true`,
        "Set secret: true so the value is KMS-encrypted, delivered in `secrets` and redacted from logs.", e.key, `key: ${e.key}`);
    }
  }
  const auth = m.auth as { type?: unknown; oauth2?: { scopes?: unknown } } | undefined;
  if ((auth?.type === "api_key" || auth?.type === "basic") && !entries.some((e) => e.secret)) {
    add("manifest.auth-without-secret", "warn", `auth.type is ${String(auth.type)} but no configuration entry is marked secret: true`,
      "Declare the credential as a required configuration entry with secret: true.", "auth", "auth:");
  }
  for (const s of asArray(auth?.oauth2?.scopes)) {
    if (typeof s === "string" && (/(^|[.:/_-])(admin|full_access|all)($|[.:/_-])|\*/i.test(s) || s === "https://mail.google.com/")) {
      add("manifest.oauth-broad-scope", "warn", `OAuth scope \`${s}\` grants broad access`, "Request the narrowest scopes that work.", s, s);
    }
  }

  // Code vs. manifest: configuration keys, ctx.fetch hosts.
  const declared = new Map(entries.map((e) => [e.key, e]));
  let usesFetch = false;
  for (const file of ctx.files) {
    if (file.isTest || file.bundled) continue;
    const lang = isSourceFor(file.path, ctx.language);
    if (!lang) continue;
    const src = file.content;
    const mask = lang === "python" ? maskPy(src) : maskJs(src);
    const at = (idx: number) => ({ file: file.path, ...lineCol(src, idx), snippet: lineAt(src, idx).trim().slice(0, 160) });
    const seen = new Set<string>();
    const useKey = (kind: string, key: string, idx: number) => {
      const isConfig = /^config(uration)?$/.test(kind);
      if (mask[idx] !== CODE || seen.has(`${isConfig}:${key}`)) return;
      seen.add(`${isConfig}:${key}`);
      const e = declared.get(key);
      if (!e) {
        out.push(finding({ rule: "manifest.config-undeclared", check: "manifest", severity: "block",
          message: `Code reads configuration key \`${key}\` that the manifest does not declare`,
          remediation: "Declare it under configuration.required or configuration.optional (secret: true for credentials).",
          ...at(idx), matched: key }));
      } else if (e.secret && isConfig) {
        out.push(finding({ rule: "manifest.secret-read-as-config", check: "manifest", severity: "warn",
          message: `Secret \`${key}\` is read from config; secrets arrive in \`secrets\`, not \`config\``,
          remediation: "Read it through the SDK's secrets accessor.",
          ...at(idx), matched: key }));
      }
    };
    for (const mm of src.matchAll(CONFIG_CALL)) useKey(mm[1]!.toLowerCase(), mm[3]!, mm.index!);
    if (lang === "typescript") {
      for (const mm of src.matchAll(CONFIG_DOT)) {
        if (["get", "require", "has", "keys", "values", "entries"].includes(mm[2]!)) continue;
        useKey(mm[1]!, mm[2]!, mm.index!);
      }
    }
    for (const mm of src.matchAll(CTX_FETCH_ANY)) if (mask[mm.index!] === CODE) usesFetch = true;
    for (const mm of src.matchAll(CTX_FETCH)) {
      if (mask[mm.index!] !== CODE) continue;
      const host = mm[2]!.replace(/^https?:\/\//, "").replace(/^[^@]*@/, "");
      if (host.includes("${") || host.includes("{")) continue;
      if (!hostAllowed(host, allow)) {
        out.push(finding({ rule: "manifest.fetch-host-not-allowed", check: "manifest", severity: "warn",
          message: `ctx.fetch calls ${host}, which is not in network.allow; the call will fail with PERMISSION_DENIED`,
          remediation: `Add ${host} to network.allow (and internet.read/internet.write to the action).`,
          ...at(mm.index!), matched: host }));
      }
    }
  }
  if (usesFetch && !hasInternet) {
    add("manifest.fetch-without-permission", "warn", "Code makes HTTP calls but no action requests internet.read or internet.write",
      "Add the internet permission to the actions that call out, and their hosts to network.allow.", "fetch-no-internet");
  }
  return out;
}
