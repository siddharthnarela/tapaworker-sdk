/** The local web playground served by `tapaworker dev` (single self-contained page, no external requests). */
export const PLAYGROUND_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TapAworker playground</title>
<style>
:root {
  --bg: #f7f7f8; --panel: #ffffff; --text: #18181b; --muted: #6b7280; --border: #e4e4e7;
  --accent: #4f46e5; --accent-soft: #eef2ff; --ok: #15803d; --ok-soft: #dcfce7; --err: #b91c1c; --err-soft: #fee2e2;
  --warn: #a16207; --warn-soft: #fef9c3; --code: #f4f4f5; --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b0b0f; --panel: #15151b; --text: #e4e4e7; --muted: #9ca3af; --border: #27272f;
    --accent: #818cf8; --accent-soft: #1e1b4b; --ok: #4ade80; --ok-soft: #052e16; --err: #f87171; --err-soft: #450a0a;
    --warn: #facc15; --warn-soft: #422006; --code: #1c1c24;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { display: flex; align-items: center; gap: 12px; padding: 12px 20px; border-bottom: 1px solid var(--border); background: var(--panel); position: sticky; top: 0; z-index: 2; flex-wrap: wrap; }
header h1 { font-size: 15px; margin: 0; font-weight: 600; }
header .meta { color: var(--muted); font-size: 13px; }
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 500; border: 1px solid transparent; white-space: nowrap; }
.b-ok { background: var(--ok-soft); color: var(--ok); } .b-err { background: var(--err-soft); color: var(--err); }
.b-warn { background: var(--warn-soft); color: var(--warn); } .b-muted { background: var(--code); color: var(--muted); }
main { display: grid; grid-template-columns: 260px minmax(0, 1fr) minmax(0, 1fr); gap: 16px; padding: 16px 20px; }
@media (max-width: 1100px) { main { grid-template-columns: 1fr; } }
section.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px; min-width: 0; }
section.card h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 10px; font-weight: 600; }
.actions button { display: block; width: 100%; text-align: left; background: none; border: 1px solid transparent; border-radius: 8px; padding: 8px 10px; color: inherit; cursor: pointer; font: inherit; margin-bottom: 4px; }
.actions button:hover { background: var(--code); }
.actions button.active { background: var(--accent-soft); border-color: var(--accent); }
.actions .id { font-family: var(--mono); font-size: 13px; }
.actions .tags { margin-top: 4px; display: flex; gap: 4px; flex-wrap: wrap; }
.desc { color: var(--muted); font-size: 13px; margin: 0 0 10px; }
textarea, input[type=text], input[type=number], input[type=password], select { width: 100%; font: 13px var(--mono); color: var(--text); background: var(--code); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
textarea { min-height: 220px; resize: vertical; }
label { display: block; font-size: 12px; color: var(--muted); margin: 10px 0 4px; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.perm { display: flex; align-items: center; gap: 6px; font: 13px var(--mono); margin: 4px 0; }
details { margin-top: 12px; border-top: 1px solid var(--border); padding-top: 8px; }
summary { cursor: pointer; color: var(--muted); font-size: 13px; }
.toolbar { display: flex; gap: 8px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
button.primary { background: var(--accent); color: white; border: 0; border-radius: 8px; padding: 8px 16px; font: 600 14px system-ui, sans-serif; cursor: pointer; }
button.primary:disabled { opacity: .5; cursor: default; }
button.ghost { background: none; border: 1px solid var(--border); color: var(--text); border-radius: 8px; padding: 7px 12px; cursor: pointer; font: inherit; }
.kbd { color: var(--muted); font-size: 12px; }
pre { background: var(--code); border-radius: 8px; padding: 10px; overflow: auto; font: 12.5px/1.5 var(--mono); margin: 6px 0 0; max-height: 420px; white-space: pre-wrap; word-break: break-word; }
.result-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.logs { width: 100%; border-collapse: collapse; font: 12px var(--mono); margin-top: 6px; }
.logs td { padding: 4px 6px; border-top: 1px solid var(--border); vertical-align: top; }
.lv-error { color: var(--err); } .lv-warn { color: var(--warn); } .lv-debug { color: var(--muted); }
.banner { margin: 12px 20px 0; padding: 10px 14px; border-radius: 10px; border: 1px solid var(--err); background: var(--err-soft); color: var(--err); white-space: pre-wrap; font: 13px var(--mono); }
.empty { color: var(--muted); font-size: 13px; }
.cfg-row { display: grid; grid-template-columns: 140px 1fr; gap: 8px; align-items: center; margin: 4px 0; }
.cfg-row code { font: 12px var(--mono); overflow: hidden; text-overflow: ellipsis; }
.src { font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
<header>
  <h1 id="title">TapAworker playground</h1>
  <span class="meta" id="meta"></span>
  <span id="status" class="badge b-muted">loading</span>
  <span style="flex:1"></span>
  <span class="meta" id="live">● live</span>
</header>
<div id="banner" class="banner" hidden></div>
<main>
  <section class="card">
    <h2>Actions</h2>
    <div class="actions" id="actions"><p class="empty">Loading…</p></div>
  </section>
  <section class="card">
    <h2 id="action-title">Input</h2>
    <p class="desc" id="action-desc"></p>
    <label for="example">Example</label>
    <select id="example"></select>
    <label for="input">Input JSON</label>
    <textarea id="input" spellcheck="false"></textarea>
    <details open>
      <summary>Context</summary>
      <div class="row">
        <div><label for="ws">workspace_id</label><input id="ws" type="text" value="ws_local"></div>
        <div><label for="wk">worker_id</label><input id="wk" type="text" value="wkr_local"></div>
        <div><label for="locale">locale</label><input id="locale" type="text" value="en-IN"></div>
        <div><label for="tz">timezone</label><input id="tz" type="text" value="Asia/Kolkata"></div>
        <div><label for="dept">department_id</label><input id="dept" type="text" value=""></div>
        <div><label for="deadline">deadline (seconds from now)</label><input id="deadline" type="number" min="1" value="60"></div>
      </div>
      <label>Granted permissions</label>
      <div id="perms"></div>
    </details>
    <details>
      <summary>Configuration and secrets</summary>
      <p class="desc">Values come from config.yaml and .env (secrets are never sent to this page). Edits here apply to the next invocation only.</p>
      <div id="config"></div>
    </details>
    <div class="toolbar">
      <button class="primary" id="run">Invoke</button>
      <span class="kbd">⌘/Ctrl + Enter</span>
      <span style="flex:1"></span>
      <button class="ghost" id="fmt">Format JSON</button>
    </div>
  </section>
  <section class="card">
    <h2>Result</h2>
    <div id="result"><p class="empty">Invoke an action to see its output, logs, errors and timing.</p></div>
  </section>
</main>
<script>
const $ = (id) => document.getElementById(id);
let state = null, current = null;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pretty = (v) => JSON.stringify(v, null, 2);
const badge = (text, kind) => '<span class="badge b-' + kind + '">' + esc(text) + '</span>';

async function load() {
  const res = await fetch("/api/state");
  state = await res.json();
  render();
}

function render() {
  const m = state.manifest;
  $("title").textContent = m ? m.name : "TapAworker playground";
  $("meta").textContent = m ? m.id + "@" + m.version + " · " + m.type + " · " + (m.runtime ? m.runtime.language : "content-only") : state.projectDir;
  const problems = state.errors.length ? state.errors : state.buildError ? [{ message: state.buildError, file: "build" }] : [];
  $("status").className = "badge " + (problems.length ? "b-err" : state.warnings.length ? "b-warn" : "b-ok");
  $("status").textContent = problems.length ? "invalid" : state.warnings.length ? state.warnings.length + " warning(s)" : "valid";
  const banner = $("banner");
  if (problems.length) {
    banner.hidden = false;
    banner.textContent = problems.map((e) => (e.file ? e.file + (e.line ? ":" + e.line : "") + "  " : "") + e.message + (e.hint ? "\n    fix: " + e.hint : "")).join("\n");
  } else banner.hidden = true;

  const list = $("actions");
  const actions = (m && m.actions) || [];
  if (!actions.length) { list.innerHTML = '<p class="empty">No actions.</p>'; return; }
  list.innerHTML = actions.map((a) => {
    const tags = [badge(a.side_effects, a.side_effects === "none" ? "muted" : "warn"), badge("risk " + a.risk, a.risk === "high" ? "err" : a.risk === "medium" ? "warn" : "muted")];
    if (a.requires_approval) tags.push(badge("approval", "warn"));
    return '<button data-id="' + esc(a.id) + '" class="' + (current && current.id === a.id ? "active" : "") + '"><div class="id">' + esc(a.id) + '</div><div class="desc" style="margin:2px 0 0">' + esc(a.name) + '</div><div class="tags">' + tags.join("") + "</div></button>";
  }).join("");
  list.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => select(b.dataset.id)));
  const keep = current && actions.find((a) => a.id === current.id);
  select(keep ? keep.id : actions[0].id, Boolean(keep));

  $("perms").innerHTML = m.permissions.length
    ? m.permissions.map((p) => '<label class="perm"><input type="checkbox" data-perm="' + esc(p) + '" checked> ' + esc(p) + "</label>").join("")
    : '<p class="empty">This resource needs no permissions.</p>';

  const entries = [].concat((m.configuration.required || []).map((e) => Object.assign({ required: true }, e)), (m.configuration.optional || []).map((e) => Object.assign({ required: false }, e)));
  $("config").innerHTML = entries.length ? entries.map((e) => {
    const src = state.settings.sources[e.key];
    if (e.secret) {
      const status = state.settings.secretKeys.includes(e.key) ? "set from " + src : (e.required ? "missing (add to .env)" : "not set");
      return '<div class="cfg-row"><code title="' + esc(e.description) + '">' + esc(e.key) + (e.required ? " *" : "") + '</code><div><input type="password" data-secret="' + esc(e.key) + '" placeholder="' + esc(status) + '" autocomplete="off"></div></div>';
    }
    const v = state.settings.config[e.key];
    return '<div class="cfg-row"><code title="' + esc(e.description) + '">' + esc(e.key) + (e.required ? " *" : "") + '</code><div><input type="text" data-config="' + esc(e.key) + '" value="' + esc(v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v)) + '"><div class="src">' + esc(src || (e.required ? "missing (add to config.yaml)" : "not set")) + "</div></div></div>";
  }).join("") : '<p class="empty">No configuration.</p>';
}

function select(id, keepInput) {
  current = state.manifest.actions.find((a) => a.id === id);
  document.querySelectorAll("#actions button").forEach((b) => b.classList.toggle("active", b.dataset.id === id));
  $("action-title").textContent = current.id;
  $("action-desc").textContent = current.description;
  const examples = current.examples || [];
  $("example").innerHTML = '<option value="">(empty input)</option>' + examples.map((e, i) => '<option value="' + i + '">' + esc(e.name) + "</option>").join("");
  if (!keepInput) {
    const saved = sessionStorageGet("input:" + id);
    if (saved) $("input").value = saved;
    else if (examples.length) { $("example").value = "0"; $("input").value = pretty(examples[0].input); }
    else $("input").value = "{}";
  }
}

function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} }

$("example").addEventListener("change", (e) => {
  const ex = (current.examples || [])[Number(e.target.value)];
  $("input").value = ex ? pretty(ex.input) : "{}";
});
$("input").addEventListener("input", () => current && sessionStorageSet("input:" + current.id, $("input").value));
$("fmt").addEventListener("click", () => { try { $("input").value = pretty(JSON.parse($("input").value)); } catch (e) { showError("Input is not valid JSON: " + e.message); } });

function showError(msg) {
  $("result").innerHTML = '<div class="result-head">' + badge("client error", "err") + "</div><pre>" + esc(msg) + "</pre>";
}

async function invoke() {
  if (!current) return;
  let input;
  try { input = JSON.parse($("input").value || "null"); } catch (e) { return showError("Input is not valid JSON: " + e.message); }
  const config = {}, secrets = {};
  document.querySelectorAll("[data-config]").forEach((el) => { if (el.value !== "") { try { config[el.dataset.config] = JSON.parse(el.value); } catch (e) { config[el.dataset.config] = el.value; } } });
  document.querySelectorAll("[data-secret]").forEach((el) => { if (el.value !== "") secrets[el.dataset.secret] = el.value; });
  const permissions = [...document.querySelectorAll("[data-perm]")].filter((el) => el.checked).map((el) => el.dataset.perm);
  const body = {
    action: current.id, input, config, secrets, permissions,
    context: { workspace_id: $("ws").value, worker_id: $("wk").value, locale: $("locale").value, timezone: $("tz").value, department_id: $("dept").value || null },
    deadlineSeconds: Number($("deadline").value) || 60,
  };
  $("run").disabled = true;
  $("result").innerHTML = '<p class="empty">Running ' + esc(current.id) + "…</p>";
  try {
    const res = await fetch("/api/invoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    renderResult(data);
  } catch (e) { showError(String(e)); }
  finally { $("run").disabled = false; }
}

function renderResult(d) {
  if (d.error && !d.response) return showError(d.error);
  const r = d.response || {};
  const ok = r.status === "ok";
  let html = '<div class="result-head">' + badge(ok ? "ok" : (r.error && r.error.code) || "error", ok ? "ok" : "err") +
    badge((r.metrics ? r.metrics.duration_ms.toFixed(1) : "?") + " ms in action", "muted") + badge(d.durationMs + " ms total", "muted");
  if (r.usage) html += badge("usage " + JSON.stringify(r.usage), "muted");
  html += "</div>";
  if (ok) html += "<label>Output</label><pre>" + esc(pretty(r.output)) + "</pre>";
  else if (r.error) {
    html += "<label>Error</label><pre>" + esc(r.error.code + ": " + r.error.message + (r.error.retryable ? "  (retryable)" : "")) + "</pre>";
    if (r.error.details) html += "<label>Details</label><pre>" + esc(pretty(r.error.details)) + "</pre>";
  }
  if (d.protocolError) html += "<label>Runner</label><pre>" + esc(d.protocolError) + "</pre>";
  const logs = r.logs || [];
  html += "<label>Logs (" + logs.length + ")</label>";
  html += logs.length ? '<table class="logs">' + logs.map((l) => '<tr><td class="lv-' + esc(l.level) + '">' + esc(l.level) + "</td><td>" + esc(l.message) + (l.fields ? '<div class="src">' + esc(JSON.stringify(l.fields)) + "</div>" : "") + "</td><td class=src>" + esc((l.at || "").slice(11, 23)) + "</td></tr>").join("") + "</table>" : '<p class="empty">No logs.</p>';
  if (d.stderr && d.stderr.trim()) html += "<details><summary>Runner stderr</summary><pre>" + esc(d.stderr) + "</pre></details>";
  html += "<details><summary>Raw response</summary><pre>" + esc(pretty(r)) + "</pre></details>";
  $("result").innerHTML = html;
}

$("run").addEventListener("click", invoke);
document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") invoke(); });

function connect() {
  const es = new EventSource("/api/events");
  es.addEventListener("state", (e) => { state = JSON.parse(e.data); render(); });
  es.onopen = () => { $("live").textContent = "● live"; $("live").style.color = "var(--ok)"; };
  es.onerror = () => { $("live").textContent = "● disconnected"; $("live").style.color = "var(--err)"; };
}
load().then(connect);
</script>
</body>
</html>
`;
