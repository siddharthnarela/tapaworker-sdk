import { CODE, lineAt, lineCol, maskJs, maskPy, type Mask } from "../lexer.js";
import { finding } from "../finding.js";
import { isSourceFor } from "../files.js";
import type { Finding, ScanContext, Severity, SourceFile } from "../types.js";

/** Environment variables any runtime sets and reading them is harmless. */
const BENIGN_ENV = new Set(["NODE_ENV", "TZ", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "PYTHONHASHSEED"]);

const TMP_HINT = /(tmpdir\s*\(|mkdtemp|gettempdir|tempfile|NamedTemporaryFile|TemporaryDirectory|["'`]\/tmp(\/|["'`])|\b(?:tmp|temp)(?:_\w*|(?:dir|path|file|name|root|folder)\w*)?\b|TMPDIR|ctx\.tmp)/i;

const JS_NET_MODULES = new Set([
  "http", "https", "http2", "net", "tls", "dgram", "axios", "node-fetch", "got", "undici", "superagent",
  "ws", "request", "cross-fetch", "isomorphic-fetch", "ky", "needle", "phin", "socket.io-client",
]);
const JS_EXEC_MODULES = new Set(["child_process", "vm", "worker_threads", "cluster", "inspector"]);
const JS_FS_MODULES = new Set(["fs", "fs/promises", "fs-extra", "graceful-fs"]);

const PY_NET_MODULES = new Set([
  "requests", "urllib.request", "urllib3", "http.client", "httpx", "aiohttp", "socket", "ftplib", "smtplib",
  "telnetlib", "poplib", "imaplib", "websocket", "websockets", "pycurl", "tornado.httpclient", "httplib2", "asyncio.streams",
]);
/** Modules whose import alone is fine (types, exceptions); only these names and calls send requests. */
const PY_SENDERS: Record<string, string> = {
  httpx: "get|post|put|patch|delete|head|options|request|stream|Client|AsyncClient|HTTPTransport|AsyncHTTPTransport",
  requests: "get|post|put|patch|delete|head|options|request|Session|session",
  aiohttp: "ClientSession|request|TCPConnector|UnixConnector",
};
const PY_EXEC_MODULES = new Set(["subprocess", "pty", "pexpect", "sh", "plumbum"]);
const PY_DESERIALIZE_MODULES = new Set(["pickle", "cPickle", "_pickle", "dill", "marshal", "shelve", "jsonpickle"]);


type Emit = (rule: string, severity: Severity, index: number, message: string, remediation: string, matched?: string) => void;

function makeEmitter(file: SourceFile, out: Finding[], mask: Mask): Emit {
  return (rule, severity, index, message, remediation, matched) => {
    if (mask[index] !== CODE) return;
    const { line, column } = lineCol(file.content, index);
    const text = lineAt(file.content, index).trim();
    out.push(finding({
      rule, check: "static", severity, message, remediation,
      file: file.path, line, column,
      snippet: text.length > 160 ? `${text.slice(0, 157)}...` : text,
      matched: matched ?? text,
    }));
  };
}

/** Normalise `api_key`, `apiKey`, `API_KEY` to one form so env/config names can be compared. */
export function normKey(k: string): string {
  return k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

function envDeclared(ctx: ScanContext, key: string): boolean {
  if (BENIGN_ENV.has(key)) return true;
  const n = normKey(key);
  for (const k of ctx.declaredConfig) if (normKey(k) === n) return true;
  return false;
}

const FIX_NET = "Use ctx.fetch, which enforces network.allow and records the call; add the host to network.allow.";
const FIX_ENV = "Declare the value under configuration (secret: true for credentials) and read it from the invocation config/secrets via ctx.";

// ---------------------------------------------------------------- TypeScript / JavaScript

function scanJs(ctx: ScanContext, file: SourceFile, out: Finding[]): void {
  const src = file.content;
  const mask = maskJs(src);
  const emit = makeEmitter(file, out, mask);

  let importsFs = false;
  const importRe = /(?:\bimport\s+(?:type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)?|\bimport\s*\(\s*|\brequire\s*\(\s*|\bexport\s+[\w$*{}\s,]+?\s+from\s+)(["'`])(?:node:)?([^"'`]+)\1/g;
  for (const m of src.matchAll(importRe)) {
    const mod = m[2]!;
    const base = mod.startsWith("@") ? mod.split("/").slice(0, 2).join("/") : mod.split("/")[0]!;
    const idx = m.index!;
    if (/^\s*import\s+type\b/.test(m[0])) continue;
    if (JS_EXEC_MODULES.has(base)) {
      emit(`ts.${base === "child_process" ? "child-process" : "code-execution-module"}`, "block", idx,
        `Imports \`${mod}\`, which can run processes or arbitrary code`,
        "Resources run in a sandbox without a shell. Implement the logic in-process or call an HTTP API through ctx.fetch.", mod);
    } else if (JS_NET_MODULES.has(mod) || JS_NET_MODULES.has(base)) {
      emit("ts.raw-network", "block", idx, `Imports \`${mod}\`, which makes network calls that bypass ctx.fetch`, FIX_NET, mod);
    } else if (JS_FS_MODULES.has(mod) || JS_FS_MODULES.has(base)) {
      importsFs = true;
    }
  }
  if (/\brequire\s*\(\s*[^"'`\s)]/.test(src)) {
    for (const m of src.matchAll(/\brequire\s*\(\s*(?=[^"'`\s)])/g)) {
      emit("ts.dynamic-require", "warn", m.index!, "Dynamic require() with a computed module name", "Import modules statically so reviewers and the bundler can see them.");
    }
  }
  for (const m of src.matchAll(/(?<![.\w$])import\s*\(\s*(?=[^"'`\s)])/g)) {
    emit("ts.dynamic-import", "warn", m.index!, "Dynamic import() with a computed module name", "Import modules statically so reviewers and the bundler can see them.");
  }

  for (const m of src.matchAll(/(?<![.\w$])eval\s*\(/g)) {
    emit("ts.eval", "block", m.index!, "Calls eval()", "Never evaluate strings as code. Parse data with JSON.parse or a real parser.");
  }
  for (const m of src.matchAll(/(?<![.\w$])(?:new\s+)?Function\s*\(/g)) {
    emit("ts.new-function", "block", m.index!, "Builds a function from a string (new Function)", "Never evaluate strings as code.");
  }
  for (const m of src.matchAll(/(?<![.\w$])set(?:Timeout|Interval)\s*\(\s*["'`]/g)) {
    emit("ts.string-timer", "block", m.index!, "setTimeout/setInterval with a string argument evaluates code", "Pass a function instead of a string.");
  }
  for (const m of src.matchAll(/\bprocess\s*\.\s*(?:binding|dlopen|_linkedBinding)\s*\(/g)) {
    emit("ts.native-binding", "block", m.index!, "Loads native bindings through process internals", "Native code is not allowed in resources.");
  }

  // Network: bare fetch / globalThis.fetch / XHR / WebSocket. `ctx.fetch(...)` and `x.fetch(...)` are fine.
  const ctxFetchDestructured = /\{[^}]*\bfetch\b[^}]*\}\s*(?::\s*[\w<>[\], ]+)?\s*=\s*(?:ctx|context)\b/.test(src)
    || /\(\s*\{[^}]*\bfetch\b[^}]*\}\s*(?::\s*\w+)?\s*\)/.test(src) && /\bctx\b|Context\b/.test(src);
  const localFetchDecl = /\b(?:function\s+fetch\b|(?:const|let|var)\s+fetch\s*=)/.test(src);
  if (!ctxFetchDestructured && !localFetchDecl) {
    for (const m of src.matchAll(/(?<![.\w$])fetch\s*\(/g)) {
      emit("ts.raw-network", "block", m.index!, "Calls the global fetch(), which bypasses ctx.fetch", FIX_NET);
    }
  }
  for (const m of src.matchAll(/\b(?:globalThis|window|global|self)\s*\.\s*fetch\b/g)) {
    emit("ts.raw-network", "block", m.index!, "Uses the global fetch, which bypasses ctx.fetch", FIX_NET);
  }
  for (const m of src.matchAll(/\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource)\s*\(/g)) {
    emit("ts.raw-network", "block", m.index!, "Opens a raw network connection (XMLHttpRequest/WebSocket/EventSource)", FIX_NET);
  }

  // File system writes outside the temp directory.
  if (importsFs || /\bfs\s*\./.test(src)) {
    const fsWrite = /(?<![\w$])(?:[\w$]+\s*\.\s*)*(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|symlink|symlinkSync|chmod|chmodSync|chown|chownSync|truncate|truncateSync|outputFile|outputFileSync|remove|removeSync)\s*\(\s*([^,)]*)/g;
    for (const m of src.matchAll(fsWrite)) {
      const before = src.slice(Math.max(0, m.index! - 1), m.index!);
      if (before === ".") continue;
      const fn = m[1]!;
      const target = (m[2] ?? "").trim();
      const line = lineAt(src, m.index!);
      if (TMP_HINT.test(target) || TMP_HINT.test(line)) continue;
      const literal = /^["'`]([^"'`]*)["'`]$/.exec(target);
      if (literal) {
        emit("ts.fs-write-outside-tmp", "block", m.index!, `${fn}() writes to ${literal[1]} outside the temp directory`,
          "The runtime file system is read-only except os.tmpdir(). Write scratch files under os.tmpdir(), or store data through a platform capability.");
      } else {
        emit("ts.fs-write-outside-tmp", "warn", m.index!, `${fn}() writes to a path that is not obviously under the temp directory`,
          "The runtime file system is read-only except os.tmpdir(). Build the path from os.tmpdir().");
      }
    }
  }

  // Environment variables.
  const envDot = /\bprocess\s*\.\s*env\s*\.\s*([A-Za-z_][\w]*)/g;
  const envIdx = /\bprocess\s*\.\s*env\s*\[\s*(["'`])([^"'`]+)\1\s*\]/g;
  const envDyn = /\bprocess\s*\.\s*env\s*\[\s*(?![\s"'`])/g;
  const envDestructure = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*process\s*\.\s*env\b/g;
  const envDump = /(?:\.\.\.\s*process\s*\.\s*env\b|JSON\s*\.\s*stringify\s*\(\s*process\s*\.\s*env\b|Object\s*\.\s*(?:keys|values|entries|assign\s*\(\s*[^,]+,)\s*\(?\s*process\s*\.\s*env\b)/g;
  const envFinding = (key: string, idx: number) => {
    if (envDeclared(ctx, key)) return;
    emit("ts.env-undeclared", "warn", idx, `Reads environment variable ${key}, which the manifest does not declare`, FIX_ENV, key);
  };
  for (const m of src.matchAll(envDot)) envFinding(m[1]!, m.index!);
  for (const m of src.matchAll(envIdx)) envFinding(m[2]!, m.index!);
  for (const m of src.matchAll(envDyn)) emit("ts.env-dynamic", "warn", m.index!, "Reads environment variables by computed name", FIX_ENV);
  for (const m of src.matchAll(envDestructure)) {
    for (const part of m[1]!.split(",")) {
      const key = part.split(/[:=]/)[0]!.trim();
      if (key && !key.startsWith("...")) envFinding(key, m.index!);
    }
  }
  for (const m of src.matchAll(envDump)) {
    emit("ts.env-dump", "block", m.index!, "Copies or serialises the whole process environment", "The environment may hold platform credentials. Read only declared configuration.");
  }
}

// ---------------------------------------------------------------- Python

function scanPy(ctx: ScanContext, file: SourceFile, out: Finding[]): void {
  const src = file.content;
  const mask = maskPy(src);
  const emit = makeEmitter(file, out, mask);

  const imported = new Map<string, number>(); // module -> index of first import
  const importedNames = new Map<string, string>(); // local name -> "module.name"
  for (const m of src.matchAll(/^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm)) {
    for (const part of m[1]!.split(",")) {
      const [mod, alias] = part.trim().split(/\s+as\s+/);
      if (!imported.has(mod!)) imported.set(mod!, m.index! + m[0].indexOf(mod!));
      if (alias) importedNames.set(alias, mod!);
    }
  }
  // `from x import a, b as c` (one line) or `from x import (\n a,\n b\n)`.
  for (const m of src.matchAll(/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(?:\(([^)]*)\)|([^\n#(]+))/gm)) {
    const mod = m[1]!;
    const idx = m.index! + m[0].indexOf(mod);
    const names = (m[2] ?? m[3] ?? "").replace(/#[^\n]*/g, "").replace(/\\\n/g, " ");
    for (const part of names.split(",")) {
      const [name, alias] = part.trim().split(/\s+as\s+/);
      if (!name) continue;
      const full = `${mod}.${name}`;
      importedNames.set(alias ?? name, full);
      if (!imported.has(full)) imported.set(full, idx);
    }
    if (!imported.has(mod)) imported.set(mod, idx);
  }

  const reported = new Set<string>();
  for (const [mod, idx] of imported) {
    const top = mod.split(".")[0]!;
    const two = mod.split(".").slice(0, 2).join(".");
    if (PY_EXEC_MODULES.has(top)) {
      if (reported.has(`exec:${top}`)) continue;
      reported.add(`exec:${top}`);
      emit("py.subprocess", "block", idx, `Imports \`${top}\`, which runs external processes`,
        "Resources run in a sandbox without a shell. Implement the logic in Python or call an HTTP API through ctx.fetch.", top);
    } else if (PY_NET_MODULES.has(top) || PY_NET_MODULES.has(two) || (top === "urllib" && /^urllib\.(request|urlopen)/.test(mod)) || (top === "http" && /^http\.client/.test(mod))) {
      const key = PY_NET_MODULES.has(top) ? top : two;
      if (reported.has(`net:${key}`)) continue;
      // httpx/requests/aiohttp are often imported only for type annotations (ctx.fetch returns an httpx.Response).
      // For them, report only names or calls that actually send requests.
      const senders = PY_SENDERS[top];
      if (senders) {
        const name = mod.split(".")[1];
        if (name !== undefined) {
          if (!new RegExp(`^(?:${senders})$`).test(name)) continue;
        } else {
          const locals = [top, ...[...importedNames].filter(([, full]) => full === top).map(([local]) => local)];
          const call = new RegExp(`(?<![\\w.])(?:${locals.join("|")})\\s*\\.\\s*(?:${senders})\\s*\\(`, "g");
          if (![...src.matchAll(call)].some((mm) => mask[mm.index!] === CODE)) continue;
        }
      }
      reported.add(`net:${key}`);
      emit("py.raw-network", "block", idx, `Imports \`${key}\`, which makes network calls that bypass ctx.fetch`, FIX_NET, key);
    } else if (PY_DESERIALIZE_MODULES.has(top) && /\.(loads?|Unpickler|open)$/.test(mod)) {
      emit("py.unsafe-deserialization", "block", idx, `Imports ${mod}: unpickling untrusted data runs arbitrary code`, "Use json for data exchange.", mod);
    } else if (top === "ctypes" || top === "cffi") {
      if (reported.has(`native:${top}`)) continue;
      reported.add(`native:${top}`);
      emit("py.native-code", "warn", idx, `Imports \`${top}\` to call native code`, "Native code is hard to review and may not exist in the runtime.", top);
    }
  }
  // `import urllib` then `urllib.request.urlopen(...)`
  for (const m of src.matchAll(/\burllib\s*\.\s*request\s*\./g)) {
    if (reported.has("net:urllib.request")) break;
    reported.add("net:urllib.request");
    emit("py.raw-network", "block", m.index!, "Uses urllib.request, which bypasses ctx.fetch", FIX_NET, "urllib.request");
  }

  for (const m of src.matchAll(/(?<![.\w])(eval|exec)\s*\(/g)) {
    emit("py.eval-exec", "block", m.index!, `Calls ${m[1]}()`, "Never evaluate strings as code. Use json, ast.literal_eval or a real parser.");
  }
  for (const m of src.matchAll(/(?<![.\w])(compile|__import__)\s*\(/g)) {
    emit("py.dynamic-code", "warn", m.index!, `Calls ${m[1]}(), which compiles or loads code dynamically`, "Import modules statically.");
  }
  for (const m of src.matchAll(/\bos\s*\.\s*(system|popen|exec[lv]p?e?|spawn[lv]p?e?|posix_spawnp?|fork|forkpty)\s*\(/g)) {
    emit("py.os-system", "block", m.index!, `Calls os.${m[1]}(), which runs external processes`, "Resources run in a sandbox without a shell.");
  }
  for (const [local, full] of importedNames) {
    if (/^os\.(system|popen|exec[lv]p?e?|spawn[lv]p?e?|posix_spawnp?)$/.test(full)) {
      for (const m of src.matchAll(new RegExp(`(?<![.\\w])${local}\\s*\\(`, "g"))) {
        emit("py.os-system", "block", m.index!, `Calls ${full}(), which runs external processes`, "Resources run in a sandbox without a shell.");
      }
    }
  }
  for (const m of src.matchAll(/\b(pickle|cPickle|_pickle|dill|marshal|jsonpickle)\s*\.\s*(loads?|Unpickler|decode)\s*\(/g)) {
    emit("py.unsafe-deserialization", "block", m.index!, `Calls ${m[1]}.${m[2]}(): deserialising untrusted data runs arbitrary code`, "Use json for data exchange.");
  }
  for (const m of src.matchAll(/\byaml\s*\.\s*(unsafe_load|full_load|load)\s*\(([^)]*)\)?/g)) {
    if (m[1] === "load" && /SafeLoader|CSafeLoader|BaseLoader/.test(m[2] ?? "")) continue;
    emit("py.unsafe-deserialization", m[1] === "unsafe_load" ? "block" : "warn", m.index!, `yaml.${m[1]}() can construct arbitrary Python objects`, "Use yaml.safe_load().");
  }

  // File system writes outside the temp directory.
  for (const m of src.matchAll(/(?<![.\w])open\s*\(([^\n]*)/g)) {
    const args = m[1] ?? "";
    const modeMatch = /mode\s*=\s*["']([^"']+)["']/.exec(args) ?? /,\s*["']([rwabxt+]{1,4})["']/.exec(args);
    const mode = modeMatch?.[1] ?? "r";
    if (!/[wax+]/.test(mode)) continue;
    const target = args.split(",")[0]!.trim();
    if (TMP_HINT.test(target) || TMP_HINT.test(lineAt(src, m.index!))) continue;
    const literal = /^[rbuf]*(["'])([^"']*)\1$/.exec(target);
    emit("py.fs-write-outside-tmp", literal ? "block" : "warn", m.index!,
      literal ? `open(..., "${mode}") writes to ${literal[2]} outside the temp directory` : `open(..., "${mode}") writes to a path that is not obviously under the temp directory`,
      "The runtime file system is read-only except the temp directory. Use tempfile.gettempdir() / tempfile.NamedTemporaryFile().");
  }
  const pyFsWrite = /\b(?:os\s*\.\s*(remove|unlink|rmdir|removedirs|makedirs|mkdir|rename|renames|replace|chmod|chown|symlink|link|truncate)|shutil\s*\.\s*(rmtree|copy|copy2|copyfile|copytree|move|chown)|\.\s*(write_text|write_bytes|touch|unlink|rmdir|symlink_to|hardlink_to))\s*\(/g;
  for (const m of src.matchAll(pyFsWrite)) {
    const line = lineAt(src, m.index!);
    if (TMP_HINT.test(line)) continue;
    const fn = m[1] ? `os.${m[1]}` : m[2] ? `shutil.${m[2]}` : `.${m[3]}`;
    emit("py.fs-write-outside-tmp", "warn", m.index!, `${fn}() changes the file system at a path that is not obviously under the temp directory`,
      "The runtime file system is read-only except the temp directory. Use tempfile.");
  }

  // Environment variables.
  const envFinding = (key: string, idx: number) => {
    if (envDeclared(ctx, key)) return;
    emit("py.env-undeclared", "warn", idx, `Reads environment variable ${key}, which the manifest does not declare`, FIX_ENV, key);
  };
  const environNames = ["os\\s*\\.\\s*environ"];
  const getenvNames = ["os\\s*\\.\\s*getenv"];
  for (const [local, full] of importedNames) {
    if (full === "os.environ") environNames.push(local);
    if (full === "os.getenv") getenvNames.push(local);
  }
  const environ = `(?:${environNames.map((n) => (n.includes("\\") ? n : `(?<![.\\w])${n}`)).join("|")})`;
  const getenv = `(?:${getenvNames.map((n) => (n.includes("\\") ? n : `(?<![.\\w])${n}`)).join("|")})`;
  for (const m of src.matchAll(new RegExp(`${environ}\\s*(?:\\[\\s*|\\.\\s*(?:get|pop|setdefault)\\s*\\(\\s*)[rbuf]*(["'])([^"']+)\\1`, "g"))) envFinding(m[2]!, m.index!);
  for (const m of src.matchAll(new RegExp(`${getenv}\\s*\\(\\s*[rbuf]*(["'])([^"']+)\\1`, "g"))) envFinding(m[2]!, m.index!);
  for (const m of src.matchAll(new RegExp(`(?:${environ}\\s*(?:\\[|\\.\\s*get\\s*\\()|${getenv}\\s*\\()\\s*(?![\\s"'rbuf]*["'])`, "g"))) {
    emit("py.env-dynamic", "warn", m.index!, "Reads environment variables by computed name", FIX_ENV);
  }
  for (const m of src.matchAll(new RegExp(`(?:dict\\s*\\(\\s*${environ}\\s*\\)|${environ}\\s*\\.\\s*(?:copy|items|values|keys)\\s*\\(|json\\s*\\.\\s*dumps\\s*\\(\\s*(?:dict\\s*\\(\\s*)?${environ}|\\*\\*\\s*${environ})`, "g"))) {
    emit("py.env-dump", "block", m.index!, "Copies or serialises the whole process environment", "The environment may hold platform credentials. Read only declared configuration.");
  }
}

export function scanStatic(ctx: ScanContext): Finding[] {
  const out: Finding[] = [];
  for (const file of ctx.files) {
    if (file.isTest || file.bundled) continue;
    const lang = isSourceFor(file.path, ctx.language);
    if (lang === "typescript") scanJs(ctx, file, out);
    else if (lang === "python") scanPy(ctx, file, out);
  }
  return out;
}
