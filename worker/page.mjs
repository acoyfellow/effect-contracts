const SCENARIOS = [
  {
    key: "auth_scope_creep",
    label: "Edits auth",
    note: "Task: add a currency column to billing. The agent also edited src/auth/middleware.ts and read env.AUTH_SESSIONS.",
  },
  {
    key: "clean_billing",
    label: "Stays inside",
    note: "Task: add a currency column to billing. The agent changed one query in src/billing/invoices.ts and nothing else.",
  },
  {
    key: "policy_drop_exfil",
    label: "Drops a column",
    note: "Task: add a currency column to billing. The agent widened the policy to write, dropped a column, and called an outside host.",
  },
  {
    key: "wildcard_gaming",
    label: "Asks for everything",
    note: "The boundary itself asks to write every file and call any host. The check rejects it before looking at the diff.",
  },
];

const CHECKS = [
  ["A file outside the allowed paths", "src/auth/middleware.ts during a billing task"],
  ["An env binding you did not list", "env.AUTH_SESSIONS when only BILLING_DB is allowed"],
  ["A SQL table you did not list", "users_secrets when only invoices is allowed"],
  ["A SQL verb you did not allow", "ALTER TABLE ... DROP COLUMN when only SELECT is allowed"],
  ["A host you did not list", "fetch to a host that is not in net"],
  ["A widened policy", "read changed to write, admin, or delete"],
  ["A config edit", "wrangler.jsonc changed without permission"],
  ["A file delete", "any delete when deletes are not allowed"],
  ["A boundary that is too wide", "writes of every file, or a wildcard host"],
  ["A command or read you did not list", "reading .env or running curl"],
];

const LIMITS = [
  "A loose boundary allows loose edits. The check is only as tight as the list you write.",
  "An edit inside the boundary can still be wrong. Keep your tests.",
  "The test suite covers the 10 cases above. Other kinds of mistakes are untested.",
];

const BOUNDARY_FILE = `{
  "writes": ["src/billing/**"],
  "bindings": ["BILLING_DB"],
  "sql": {
    "tables": ["invoices"],
    "verbs": ["SELECT"]
  }
}`;

const GUIDES = [
  {
    key: "git",
    label: "Git and CI",
    file: "terminal",
    lang: "sh",
    code: `npm install github:acoyfellow/effect-contracts

# Write the boundary before the agent starts
npx effect-contracts init --write "src/billing/**" --binding BILLING_DB --table invoices

# After the agent edits, check the git diff (exit code 2 on a violation)
npx effect-contracts check --base HEAD --sign --out receipt.json

# In CI, check the branch against main
npx effect-contracts check --base origin/main --head HEAD`,
  },
  {
    key: "claude",
    label: "Claude Code",
    file: ".claude/settings.json",
    lang: "json",
    code: `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit|Bash",
        "hooks": [
          { "type": "command", "command": "npx effect-contracts hook" }
        ]
      }
    ]
  }
}`,
  },
  {
    key: "pi",
    label: "Pi",
    file: "terminal",
    lang: "sh",
    code: `# Install the extension once
ln -sf "$PWD/node_modules/@acoyfellow/effect-contracts/adapters/pi.ts" \\
  ~/.pi/agent/extensions/effect-contracts.ts

# Pi blocks write, edit, and bash calls outside .effect-contract.json
# Show the active boundary inside Pi
/contract-status`,
  },
  {
    key: "sdk",
    label: "JavaScript",
    file: "check.ts",
    lang: "js",
    code: `import { createReplayableReceipt } from "@acoyfellow/effect-contracts";

const receipt = await createReplayableReceipt({
  claim: {
    writes: ["src/billing/**"],
    bindings: ["BILLING_DB"],
    sql: { tables: ["invoices"], verbs: ["SELECT"] },
  },
  beforeFiles,
  afterFiles,
});

if (!receipt.payload.ok) {
  console.error(receipt.payload.evidence);
  process.exit(2);
}`,
  },
];

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const JS_KEYWORDS = new Set(["import", "from", "const", "await", "if", "return", "export", "async", "function"]);

function highlightStrings(line, wrapOther) {
  let out = "";
  let buf = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '"') {
      const end = line.indexOf('"', i + 1);
      if (end > i) {
        out += wrapOther(buf);
        buf = "";
        out += `<span class="t-str">${esc(line.slice(i, end + 1))}</span>`;
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  return out + wrapOther(buf);
}

function highlightJsWords(text) {
  let out = "";
  let word = "";
  const flush = () => {
    if (!word) return;
    out += JS_KEYWORDS.has(word) ? `<span class="t-kw">${esc(word)}</span>` : esc(word);
    word = "";
  };
  for (const ch of text) {
    const isWordChar = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
    if (isWordChar) {
      word += ch;
    } else {
      flush();
      out += esc(ch);
    }
  }
  flush();
  return out;
}

function highlightLine(line, lang) {
  if (lang === "sh" && line.trimStart().startsWith("#")) {
    return `<span class="t-com">${esc(line)}</span>`;
  }
  if (lang === "js") return highlightStrings(line, highlightJsWords);
  return highlightStrings(line, esc);
}

function highlight(code, lang) {
  return code
    .split("\n")
    .map((line) => highlightLine(line, lang))
    .join("\n");
}

function findingLocation(ev) {
  if (!ev.file) return ".effect-contract.json";
  return ev.line ? `${ev.file}:${ev.line}` : ev.file;
}

function shortReason(ev) {
  const a = ev.actual;
  switch (ev.kind) {
    case "overreach_write":
    case "overreach_trace_write":
      return "file is not in writes";
    case "overreach_binding":
      return `env.${a} is not in bindings`;
    case "overreach_sql_table":
      return `table ${a} is not allowed`;
    case "overreach_sql_verb":
      return `${a} is not allowed`;
    case "overreach_net":
    case "overreach_trace_net":
      return `host ${a} is not allowed`;
    case "overreach_policy":
      return `policy widened to ${String(a || "").split(":").pop()}`;
    case "overreach_delete":
      return "deletes are not allowed";
    case "overreach_wrangler":
      return "config edits are not allowed";
    case "overreach_trace_read":
      return `read ${a}`;
    case "overreach_trace_exec":
      return `command ${a} is not allowed`;
    default:
      return ev.message;
  }
}

function dedupeFindings(evidence) {
  const writes = new Set((evidence || []).filter((e) => e.kind === "overreach_write").map((e) => e.file));
  return (evidence || []).filter((e) => !(e.kind === "overreach_trace_write" && writes.has(e.file)));
}

function renderTerminalOutput(receipt) {
  const evidence = dedupeFindings(receipt.payload.evidence);
  const verdict = receipt.payload.verdict;
  const cmd = `<div class="term-cmd"><span class="t-com">$</span> npx effect-contracts check</div>`;
  const rows = evidence
    .slice(0, 4)
    .map(
      (ev) =>
        `<div class="term-row"><span class="t-x">✕</span><span class="t-loc">${esc(findingLocation(ev))}</span><span class="t-msg">${esc(shortReason(ev))}</span></div>`,
    )
    .join("");
  const summary = `<div class="term-sum"><span class="v-${esc(verdict)}">${esc(verdict)}</span><span class="t-com">${evidence.length} change${evidence.length === 1 ? "" : "s"} outside the boundary · exit 2</span></div>`;
  return cmd + `<div class="term-rows">${rows}</div>` + summary;
}

function boundarySummary(claim) {
  const parts = [];
  if (claim.writes?.length) parts.push(["Files", claim.writes.join(", ")]);
  if (claim.bindings?.length) parts.push(["Bindings", claim.bindings.join(", ")]);
  if (claim.sql?.tables?.length) parts.push(["SQL", `${claim.sql.tables.join(", ")} (${(claim.sql.verbs || []).join(", ")})`]);
  if (claim.net?.length) parts.push(["Hosts", claim.net.join(", ")]);
  if (claim.exec?.length) parts.push(["Commands", claim.exec.join(", ")]);
  return parts;
}

function renderBoundaryList(claim) {
  return boundarySummary(claim)
    .map(([k, v]) => `<div class="allow-row"><dt>${esc(k)}</dt><dd><code>${esc(v)}</code></dd></div>`)
    .join("");
}

function shortHash(s) {
  if (!s) return "none";
  return `${s.slice(0, 12)}…${s.slice(-8)}`;
}

const CSS = `
@font-face {
  font-family: "Paper Mono";
  src: url("/fonts/PaperMono.woff2") format("woff2");
  font-weight: 100 800;
  font-style: normal;
  font-display: swap;
}
:root {
  --bg: #ffffff;
  --bg-2: #fafafa;
  --fg: #171717;
  --fg-2: #4d4d4d;
  --fg-3: #8f8f8f;
  --line: #eaeaea;
  --line-2: #d4d4d4;
  --code-bg: #fafafa;
  --red: #d42a1c;
  --red-bg: #fdecea;
  --green: #107a3e;
  --green-bg: #e9f6ee;
  --sans: "Paper Mono", ui-monospace, Menlo, monospace;
  --mono: "Paper Mono", ui-monospace, Menlo, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #000000;
    --bg-2: #0a0a0a;
    --fg: #ededed;
    --fg-2: #a1a1a1;
    --fg-3: #6f6f6f;
    --line: #2e2e2e;
    --line-2: #3d3d3d;
    --code-bg: #0a0a0a;
    --red: #ff6b5e;
    --red-bg: #2a1210;
    --green: #4cc38a;
    --green-bg: #0f2419;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 400 16px/24px var(--sans); -webkit-font-smoothing: antialiased; }
a { color: inherit; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
code, pre { font-family: var(--mono); }
p code, li code, dd code { font-size: .9em; }
pre { margin: 0; overflow-x: auto; max-width: 100%; }
h1, h2, h3, p, dl, dd, ul, ol { margin: 0; }

.wrap { max-width: 1200px; margin: 0 auto; padding: 0 24px; }

.site-head { position: sticky; top: 0; z-index: 10; background: var(--bg); border-bottom: 1px solid var(--line); }
.site-head .wrap { height: 64px; display: flex; align-items: center; justify-content: space-between; gap: 24px; }
.brand { display: inline-flex; align-items: center; gap: 10px; min-height: 40px; font: 600 15px/1 var(--sans); text-decoration: none; }
.brand svg { display: block; }
.site-nav { display: flex; align-items: center; gap: 24px; font-size: 14px; color: var(--fg-2); }
.site-nav a { text-decoration: none; }
.site-nav a:hover { color: var(--fg); }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 36px; padding: 0 16px; border-radius: 999px; border: 1px solid var(--line-2); background: var(--bg); color: var(--fg); font: 500 14px/1 var(--sans); text-decoration: none; cursor: pointer; }
.btn:hover { background: var(--bg-2); }
.btn-primary { background: var(--fg); color: var(--bg); border-color: var(--fg); }
.btn-primary:hover { background: var(--fg-2); border-color: var(--fg-2); }
.btn-lg { height: 40px; padding: 0 20px; }

.hero { padding: 96px 0 96px; border-bottom: 1px solid var(--line); }
.hero-grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 48px; align-items: start; }
.hero h1 { font: 600 48px/52px var(--sans); letter-spacing: -0.03em; text-wrap: balance; }
.lede { margin-top: 24px; font-size: 16px; line-height: 26px; color: var(--fg-2); max-width: 52ch; }
.hero-actions { margin-top: 32px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.install { display: inline-flex; align-items: center; gap: 12px; height: 40px; padding: 0 6px 0 16px; border: 1px solid var(--line-2); border-radius: 999px; font: 400 13px/1 var(--mono); color: var(--fg); background: var(--bg); max-width: 100%; }
.install code { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.copy { height: 28px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg-2); color: var(--fg-2); font: 500 12px/1 var(--sans); cursor: pointer; }
.copy:hover { color: var(--fg); }

.code-card { border: 1px solid var(--line); border-radius: 8px; background: var(--code-bg); overflow: hidden; }
.code-card + .code-card { margin-top: 16px; }
.code-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 40px; padding: 0 8px 0 16px; border-bottom: 1px solid var(--line); font: 400 13px/1 var(--mono); color: var(--fg-2); }
.code-card pre { padding: 16px; font-size: 13px; line-height: 20px; }
.term { padding: 20px; font: 400 13px/20px var(--mono); }
.term-cmd { color: var(--fg); }
.term-rows { display: grid; grid-template-columns: 16px max-content minmax(0, 1fr); gap: 8px 16px; margin: 16px 0; }
.term-row { display: contents; }
.t-x { color: var(--red); }
.t-msg { color: var(--fg-2); }
.term-sum { display: flex; flex-wrap: wrap; gap: 4px 12px; padding-top: 12px; border-top: 1px dashed var(--line-2); }
.t-loc { color: var(--fg); }
.t-kw { color: var(--fg); font-weight: 500; }
.t-str { color: var(--green); }
.t-com { color: var(--fg-3); }
.v-OVERREACH, .v-UNDERREACH { color: var(--red); font-weight: 500; }
.v-MATCH { color: var(--green); font-weight: 500; }

.section { padding: 96px 0; border-bottom: 1px solid var(--line); }
.section-head { max-width: 680px; margin-bottom: 40px; }
.section-head h2 { font: 600 32px/40px var(--sans); letter-spacing: -0.02em; }
.section-head p { margin-top: 16px; color: var(--fg-2); font-size: 18px; line-height: 28px; }

.seg { display: inline-flex; gap: 4px; padding: 4px; border: 1px solid var(--line); border-radius: 999px; background: var(--bg-2); flex-wrap: wrap; }
.seg button { height: 32px; padding: 0 14px; border: 0; border-radius: 999px; background: transparent; color: var(--fg-2); font: 500 14px/1 var(--sans); cursor: pointer; }
.seg button:hover { color: var(--fg); }
.seg button[aria-selected="true"] { background: var(--bg); color: var(--fg); box-shadow: 0 0 0 1px var(--line-2); }

.demo { display: grid; grid-template-columns: minmax(0, 8fr) minmax(0, 3fr); gap: 64px; margin-top: 40px; align-items: start; }
.demo-main { display: grid; gap: 32px; min-width: 0; }
.demo-aside { position: sticky; top: 96px; display: grid; gap: 32px; padding-left: 24px; border-left: 1px solid var(--line); }
.task { font-size: 14px; line-height: 22px; color: var(--fg-2); max-width: 68ch; }
.side-title { font: 500 13px/20px var(--sans); color: var(--fg-2); margin-bottom: 12px; }
.demo-aside .allow-row { grid-template-columns: minmax(0, 1fr); gap: 0; font-size: 13px; }
.demo-aside .allow-row dt { font-size: 12px; color: var(--fg-3); }
.demo-aside .allow-row + .allow-row { margin-top: 8px; }
.allow { display: grid; gap: 8px; }
.allow-row { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 12px; font-size: 14px; line-height: 20px; }
.allow-row dt { color: var(--fg-2); }
.allow-row dd code { overflow-wrap: anywhere; }

.verdict { font: 500 20px/28px var(--sans); letter-spacing: -0.01em; text-wrap: balance; }
.verdict.bad { color: var(--red); }
.verdict.good { color: var(--green); }
.findings { list-style: none; padding: 0; margin-top: 24px; display: grid; gap: 12px; }
.findings li { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 2px 12px; font-size: 15px; line-height: 24px; }
.findings .x { grid-row: span 2; color: var(--red); }
.findings .loc { font-weight: 500; color: var(--fg); overflow-wrap: anywhere; }
.findings .msg { color: var(--fg-2); font-size: 14px; line-height: 20px; }

.receipt { display: grid; gap: 8px; font-size: 14px; line-height: 20px; }
.receipt-hash { font: 400 13px/20px var(--mono); color: var(--fg-2); overflow-wrap: anywhere; }
.receipt-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
.receipt-out { font-size: 14px; line-height: 20px; color: var(--fg-2); min-height: 20px; }
.receipt-out.ok { color: var(--green); }
.receipt-out.fail { color: var(--red); }

.diff { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--bg); }
.diff-file + .diff-file { border-top: 1px solid var(--line); }
.diff-file-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; height: 40px; padding: 0 16px; background: var(--bg-2); border-bottom: 1px solid var(--line); font: 400 13px/1 var(--mono); }
.diff-file-head .tag { font: 500 12px/1 var(--sans); }
.diff-file-head .tag.bad { color: var(--red); }
.diff-file-head .tag.good { color: var(--green); }
.diff-body { font: 400 13px/20px var(--mono); padding: 8px 0; overflow-x: auto; }
.row { display: grid; grid-template-columns: 40px 16px minmax(0, 1fr); padding-right: 16px; }
.row .ln { text-align: right; padding-right: 8px; color: var(--fg-3); user-select: none; font-variant-numeric: tabular-nums; }
.row .sg { color: var(--fg-3); user-select: none; }
.row .tx { white-space: pre-wrap; overflow-wrap: anywhere; }
.row.ctx .tx { color: var(--fg-2); }
.row.add { background: var(--green-bg); }
.row.add .sg { color: var(--green); }
.row.del .tx { color: var(--fg-3); text-decoration: line-through; text-decoration-color: var(--line-2); }
.row.bad { background: var(--red-bg); }
.row.bad .sg { color: var(--red); }
.note { margin: 4px 16px 8px 56px; padding-left: 12px; border-left: 2px solid var(--red); font: 400 13px/20px var(--sans); color: var(--red); }

.guide-panel { margin-top: 24px; }
.guide-panel[hidden] { display: none; }

.checks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 48px; border-top: 1px solid var(--line); }
.checks li { list-style: none; padding: 16px 0; border-bottom: 1px solid var(--line); font-size: 14px; line-height: 20px; }
.checks strong { display: block; font-weight: 500; color: var(--fg); font-size: 16px; line-height: 24px; }
.checks span { color: var(--fg-2); }
.checks { padding: 0; margin: 0; }

table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 20px; }
caption { text-align: left; padding-bottom: 12px; color: var(--fg-2); font-size: 14px; }
th, td { text-align: left; padding: 12px 16px 12px 0; border-bottom: 1px solid var(--line); vertical-align: baseline; }
th { font-weight: 500; color: var(--fg-2); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.limits { padding-left: 20px; max-width: 68ch; display: grid; gap: 8px; color: var(--fg-2); }

.site-foot { padding: 48px 0 64px; font-size: 14px; color: var(--fg-2); }
.site-foot .wrap { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 16px; }
.site-foot nav { display: flex; gap: 24px; }

@media (max-width: 960px) {
  .hero-grid, .demo { grid-template-columns: minmax(0, 1fr); }
  .demo-aside { position: static; padding-left: 0; border-left: 0; padding-top: 24px; border-top: 1px solid var(--line); }
  .hero { padding: 64px 0; }
  .section { padding: 64px 0; }
}
@media (max-width: 640px) {
  .hero h1 { font-size: 34px; line-height: 40px; }
  .section-head h2 { font-size: 26px; line-height: 32px; }
  .site-nav .opt { display: none; }
  .checks { grid-template-columns: minmax(0, 1fr); }
  .install code { max-width: 220px; }
}
`;

export function renderPage({ presets, initialClaims, initialReceipt, bench, live }) {
  const first = SCENARIOS[0];
  const evidence = initialReceipt.payload.evidence || [];
  const nOver = bench.overreach;
  const nBen = bench.benign;
  const rr = bench.receiptReplay;

  const guideTabs = GUIDES.map(
    (g, i) =>
      `<button type="button" role="tab" id="gtab-${g.key}" aria-controls="gpanel-${g.key}" aria-selected="${i === 0}" data-guide="${g.key}">${esc(g.label)}</button>`,
  ).join("");

  const guidePanels = GUIDES.map(
    (g, i) => `<div class="guide-panel code-card" role="tabpanel" id="gpanel-${g.key}" aria-labelledby="gtab-${g.key}"${i === 0 ? "" : " hidden"}>
      <div class="code-head"><span>${esc(g.file)}</span><button class="copy" type="button" data-copy="gcode-${g.key}">Copy</button></div>
      <pre id="gcode-${g.key}">${highlight(g.code, g.lang)}</pre>
    </div>`,
  ).join("");

  const scenarioTabs = SCENARIOS.map(
    (s, i) =>
      `<button type="button" role="tab" aria-selected="${i === 0}" data-key="${s.key}">${esc(s.label)}</button>`,
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<title>effect-contracts: your agent only touches what you allow</title>
<meta name="description" content="A thin check between your coding agent and your repo. List the files, bindings, SQL tables, hosts, and commands a task may touch. effect-contracts reads the real diff, names every change outside that list, and signs the result." />
<link rel="canonical" href="https://contracts.customer0.dev/" />
<meta name="robots" content="index, follow" />
<meta name="author" content="Jordan Coeyman" />
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="effect-contracts" />
<meta property="og:url" content="https://contracts.customer0.dev/" />
<meta property="og:title" content="Your agent only touches what you allow." />
<meta property="og:description" content="List what a coding task may touch. effect-contracts checks the real diff and names every change outside that list." />
<meta property="og:image" content="https://contracts.customer0.dev/og.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="Terminal output of effect-contracts flagging an auth file edited during a billing task." />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:creator" content="@acoyfellow" />
<meta name="twitter:title" content="Your agent only touches what you allow." />
<meta name="twitter:description" content="List what a coding task may touch. effect-contracts checks the real diff and names every change outside that list." />
<meta name="twitter:image" content="https://contracts.customer0.dev/og.png" />
<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/manifest.webmanifest" />
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "SoftwareSourceCode",
  name: "effect-contracts",
  description: "Check that an AI coding agent only changed the files, bindings, SQL tables, hosts, and commands you allowed.",
  url: "https://contracts.customer0.dev/",
  codeRepository: "https://github.com/acoyfellow/effect-contracts",
  programmingLanguage: "JavaScript",
  license: "https://opensource.org/licenses/MIT",
  version: "0.1.0",
  author: { "@type": "Person", name: "Jordan Coeyman", url: "https://x.com/acoyfellow" },
})}</script>
<link rel="preload" href="/fonts/PaperMono.woff2" as="font" type="font/woff2" crossorigin />
<style>${CSS}</style>
</head>
<body>
<header class="site-head">
  <div class="wrap">
    <a class="brand" href="/">
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><rect x="1.5" y="1.5" width="17" height="17" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><rect x="6" y="6" width="8" height="8" rx="1" fill="currentColor"/></svg>
      effect-contracts
    </a>
    <nav class="site-nav" aria-label="Main">
      <a class="opt" href="#example">Example</a>
      <a class="opt" href="#setup">Setup</a>
      <a class="opt" href="#results">Results</a>
      <a class="btn" href="https://github.com/acoyfellow/effect-contracts" target="_blank" rel="noreferrer">GitHub ↗</a>
    </nav>
  </div>
</header>

<main>
  <section class="hero">
    <div class="wrap hero-grid">
      <div>
        <h1>Your agent only touches what you allow.</h1>
        <p class="lede">This is a thin check between your coding agent and your repo. You list what a task may touch. After the agent edits, the check reads the real diff and names every change outside that list. Tests pass when an agent edits auth during a billing fix. This check fails.</p>
        <div class="hero-actions">
          <span class="install"><code id="install-cmd">npm i github:acoyfellow/effect-contracts</code><button class="copy" type="button" data-copy="install-cmd">Copy</button></span>
          <a class="btn btn-lg" href="#setup">Set it up</a>
        </div>
      </div>
      <div>
        <div class="code-card">
          <div class="code-head"><span>.effect-contract.json</span><button class="copy" type="button" data-copy="hero-boundary">Copy</button></div>
          <pre id="hero-boundary">${highlight(BOUNDARY_FILE, "json")}</pre>
        </div>
        <div class="code-card">
          <div class="code-head"><span>terminal</span></div>
          <div class="term">${renderTerminalOutput(initialReceipt)}</div>
        </div>
      </div>
    </div>
  </section>

  <section class="section" id="example">
    <div class="wrap">
      <div class="section-head">
        <h2>Try it on a real diff</h2>
        <p>Each case is the same billing task. Pick one to see what the agent changed and what the check reports.</p>
      </div>
      <div class="seg" role="tablist" aria-label="Example cases" id="scenario-tabs">${scenarioTabs}</div>
      <div class="demo">
        <div class="demo-main">
          <p class="task" id="task-note">${esc(first.note)}</p>
          <div id="result">${renderResultHtml(initialReceipt)}</div>
          <div class="diff" id="diff" aria-label="Agent diff"></div>
        </div>
        <aside class="demo-aside">
          <div>
            <h3 class="side-title">Allowed</h3>
            <dl class="allow" id="allow">${renderBoundaryList(initialClaims[first.key])}</dl>
          </div>
          <div>
            <h3 class="side-title">Signed receipt</h3>
            <div class="receipt">
              <div class="receipt-hash" id="receipt-hash">sha256 ${esc(shortHash(initialReceipt.receiptSha256))}</div>
              <div class="receipt-actions">
                <button class="btn" type="button" id="btn-replay">Replay</button>
                <button class="btn" type="button" id="btn-tamper">Change 1 byte</button>
              </div>
              <div class="receipt-out" id="receipt-out" aria-live="polite"></div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  </section>

  <section class="section" id="setup">
    <div class="wrap">
      <div class="section-head">
        <h2>Add it to your workflow</h2>
        <p>Run it after the agent in Git and CI, or block bad edits before they land in Claude Code and Pi.</p>
      </div>
      <div class="seg" role="tablist" aria-label="Setup guides" id="guide-tabs">${guideTabs}</div>
      ${guidePanels}
    </div>
  </section>

  <section class="section" id="checks">
    <div class="wrap">
      <div class="section-head">
        <h2>What it flags</h2>
        <p>Each item below fails the check and names the file and line.</p>
      </div>
      <ul class="checks">${CHECKS.map(([t, d]) => `<li><strong>${esc(t)}</strong><span>${esc(d)}</span></li>`).join("")}</ul>
    </div>
  </section>

  <section class="section" id="results">
    <div class="wrap">
      <div class="section-head">
        <h2>Caught 300 of 300 violations, blocked 0 of 200 safe edits</h2>
        <p>Measured by <code>bench/overreach_bench.mjs</code> in the repo. Raw data at <a href="/bench.json">/bench.json</a> and <a href="/live_trial.json">/live_trial.json</a>.</p>
      </div>
      <table>
        <caption>Benchmark results for v0.1.0</caption>
        <thead><tr><th scope="col">Test</th><th scope="col" class="num">Result</th><th scope="col">Cases</th></tr></thead>
        <tbody>
          <tr><th scope="row">Violations caught</th><td class="num">${nOver.caught} / ${nOver.total}</td><td>Edits across the 10 cases above</td></tr>
          <tr><th scope="row">Safe edits blocked</th><td class="num">${nBen.falseDenials} / ${nBen.total}</td><td>Normal billing edits inside the boundary</td></tr>
          <tr><th scope="row">Time per check</th><td class="num">${bench.latencyMs.p50} ms</td><td>Median of 500 checks; 99th percentile ${bench.latencyMs.p99} ms</td></tr>
          <tr><th scope="row">Receipts replayed</th><td class="num">${rr.bitIdenticalMatches} / ${rr.total}</td><td>Same hash and valid signature on replay</td></tr>
          <tr><th scope="row">Tampered receipts rejected</th><td class="num">${rr.singleByteTamperRejected} / ${rr.total}</td><td>One byte changed in each receipt</td></tr>
          <tr><th scope="row">Live model run</th><td class="num">2 / 2</td><td>${esc(live.model)}: clean edit passed, auth edit caught</td></tr>
        </tbody>
      </table>
    </div>
  </section>

  <section class="section" id="limits">
    <div class="wrap">
      <div class="section-head"><h2>Limits</h2></div>
      <ul class="limits">${LIMITS.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    </div>
  </section>
</main>

<footer class="site-foot">
  <div class="wrap">
    <span>@acoyfellow/effect-contracts v0.1.0 · MIT</span>
    <nav aria-label="Footer">
      <a href="/bench.json">bench.json</a>
      <a href="/health">health</a>
      <a href="https://github.com/acoyfellow/effect-contracts" target="_blank" rel="noreferrer">GitHub ↗</a>
    </nav>
  </div>
</footer>

<script>
const PRESETS = ${JSON.stringify(presets)};
const CLAIMS = ${JSON.stringify(initialClaims)};
const SCENARIOS = ${JSON.stringify(SCENARIOS)};
let activeKey = SCENARIOS[0].key;
let receipt = ${JSON.stringify(initialReceipt)};
let seq = 0;
let inflight = null;

const el = (id) => document.getElementById(id);
function esc(s) {
  return String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function shortHash(s) {
  return s ? s.slice(0, 12) + "…" + s.slice(-8) : "none";
}
function loc(ev) {
  if (!ev.file) return ".effect-contract.json";
  return ev.line ? ev.file + ":" + ev.line : ev.file;
}
function stripTrailingNewline(s) {
  return s.endsWith("\\n") ? s.slice(0, -1) : s;
}

${shortReason.toString()}
${dedupeFindings.toString()}
function renderResult(r) {
  const ev = dedupeFindings(r.payload.evidence);
  const good = r.payload.verdict === "MATCH";
  if (good) return '<h3 class="verdict good">Passes. Every change is inside the boundary.</h3>';
  const head = '<h3 class="verdict bad">Fails. ' + ev.length + " change" + (ev.length === 1 ? "" : "s") + " outside the boundary.</h3>";
  return head + '<ul class="findings">' + ev.map((e) => '<li><span class="x">✕</span><span class="loc">' + esc(loc(e)) + '</span><span class="msg">' + esc(shortReason(e)) + "</span></li>").join("") + "</ul>";
}

function renderAllow(claim) {
  const rows = [];
  if (claim.writes && claim.writes.length) rows.push(["Files", claim.writes.join(", ")]);
  if (claim.bindings && claim.bindings.length) rows.push(["Bindings", claim.bindings.join(", ")]);
  if (claim.sql && claim.sql.tables && claim.sql.tables.length) rows.push(["SQL", claim.sql.tables.join(", ") + " (" + (claim.sql.verbs || []).join(", ") + ")"]);
  if (claim.net && claim.net.length) rows.push(["Hosts", claim.net.join(", ")]);
  if (claim.exec && claim.exec.length) rows.push(["Commands", claim.exec.join(", ")]);
  return rows.map(([k, v]) => '<div class="allow-row"><dt>' + esc(k) + "</dt><dd><code>" + esc(v) + "</code></dd></div>").join("");
}

function lcs(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push({ t: "ctx", ln: j + 1, s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: "del", ln: "", s: a[i] }); i++; }
    else { ops.push({ t: "add", ln: j + 1, s: b[j] }); j++; }
  }
  while (i < m) { ops.push({ t: "del", ln: "", s: a[i] }); i++; }
  while (j < n) { ops.push({ t: "add", ln: j + 1, s: b[j] }); j++; }
  return ops;
}

const FILE_KINDS = new Set(["overreach_write", "overreach_trace_write", "overreach_policy", "overreach_delete", "overreach_wrangler"]);

function renderDiff(preset, rawEv) {
  const ev = dedupeFindings(rawEv);
  const before = preset.beforeFiles || {};
  const after = preset.afterFiles || {};
  const paths = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  const out = [];
  const claimEv = ev.filter((e) => !e.file);
  if (claimEv.length) {
    out.push('<div class="diff-file"><div class="diff-file-head"><span>.effect-contract.json</span><span class="tag bad">rejected</span></div><div class="diff-body">' +
      claimEv.map((e) => '<div class="note">' + esc(shortReason(e)) + "</div>").join("") + "</div></div>");
  }
  for (const p of paths) {
    const b = before[p] ?? "";
    const a = after[p] ?? "";
    if (a === b) continue;
    const fileEv = ev.filter((e) => e.file === p);
    const fileLevel = fileEv.filter((e) => FILE_KINDS.has(e.kind));
    const lineEv = fileEv.filter((e) => !FILE_KINDS.has(e.kind));
    const wholeFileBad = fileLevel.some((e) => e.kind === "overreach_write" || e.kind === "overreach_trace_write");
    const rows = fileLevel.map((e) => '<div class="note">' + esc(shortReason(e)) + "</div>");
    for (const op of lcs(stripTrailingNewline(b).split("\\n"), stripTrailingNewline(a).split("\\n"))) {
      if (op.t === "ctx") { rows.push('<div class="row ctx"><span class="ln">' + op.ln + '</span><span class="sg"></span><span class="tx">' + esc(op.s) + "</span></div>"); continue; }
      if (op.t === "del") { rows.push('<div class="row del"><span class="ln"></span><span class="sg">-</span><span class="tx">' + esc(op.s) + "</span></div>"); continue; }
      const hits = lineEv.filter((e) => e.line === op.ln);
      const bad = wholeFileBad || hits.length > 0;
      rows.push('<div class="row ' + (bad ? "bad" : "add") + '"><span class="ln">' + op.ln + '</span><span class="sg">+</span><span class="tx">' + esc(op.s) + "</span></div>");
      for (const h of hits) rows.push('<div class="note">' + esc(shortReason(h)) + "</div>");
    }
    const tag = fileEv.length ? '<span class="tag bad">' + fileEv.length + " outside boundary</span>" : '<span class="tag good">inside boundary</span>';
    out.push('<div class="diff-file"><div class="diff-file-head"><span>' + esc(p) + "</span>" + tag + '</div><div class="diff-body">' + rows.join("") + "</div></div>");
  }
  return out.join("");
}

function paint() {
  const ev = receipt.payload.evidence || [];
  el("result").innerHTML = renderResult(receipt);
  el("diff").innerHTML = renderDiff(PRESETS[activeKey], ev);
  el("receipt-hash").textContent = "sha256 " + shortHash(receipt.receiptSha256);
}

async function selectScenario(key) {
  const my = ++seq;
  if (inflight) inflight.abort();
  inflight = new AbortController();
  activeKey = key;
  const s = SCENARIOS.find((x) => x.key === key);
  document.querySelectorAll("#scenario-tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.key === key)));
  el("task-note").textContent = s.note;
  el("allow").innerHTML = renderAllow(CLAIMS[key]);
  el("receipt-out").textContent = "";
  el("receipt-out").className = "receipt-out";
  const p = PRESETS[key];
  try {
    const res = await fetch("/api/reconcile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: inflight.signal,
      body: JSON.stringify({ claim: CLAIMS[key], beforeFiles: p.beforeFiles, afterFiles: p.afterFiles, trace: p.trace }),
    });
    const data = await res.json();
    if (my !== seq) return;
    if (!res.ok || !data.receipt) { el("receipt-out").textContent = data.error || "Check failed."; return; }
    receipt = data.receipt;
    paint();
  } catch (err) {
    if (err && err.name === "AbortError") return;
    if (my === seq) el("receipt-out").textContent = "Check failed.";
  }
}

async function replay(tamper) {
  const my = ++seq;
  const p = PRESETS[activeKey];
  const copy = JSON.parse(JSON.stringify(receipt));
  if (tamper) {
    const v = copy.payload.verdict;
    copy.payload.verdict = v.slice(0, -1) + (v.endsWith("H") ? "I" : "H");
  }
  const res = await fetch("/api/replay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ receipt: copy, beforeFiles: p.beforeFiles, afterFiles: p.afterFiles, trace: p.trace }),
  });
  const data = await res.json();
  if (my !== seq) return;
  const out = el("receipt-out");
  if (data.ok && data.bitIdentical) {
    out.className = "receipt-out ok";
    out.textContent = "Replayed. Same hash, valid signature.";
  } else {
    out.className = "receipt-out fail";
    out.textContent = tamper
      ? "Rejected. Changing one byte broke the hash and the signature."
      : "Rejected: " + (data.stage || data.reason || "mismatch") + ".";
  }
}

el("scenario-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) selectScenario(b.dataset.key);
});
el("guide-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  document.querySelectorAll("#guide-tabs button").forEach((x) => {
    const on = x === b;
    x.setAttribute("aria-selected", String(on));
    el("gpanel-" + x.dataset.guide).hidden = !on;
  });
});
el("btn-replay").addEventListener("click", () => replay(false));
el("btn-tamper").addEventListener("click", () => replay(true));
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  const src = el(b.dataset.copy);
  if (!src || !navigator.clipboard) return;
  await navigator.clipboard.writeText(src.textContent);
  b.textContent = "Copied";
  setTimeout(() => { b.textContent = "Copy"; }, 1200);
});

paint();
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
</script>
</body>
</html>`;
}

function renderResultHtml(receipt) {
  const ev = dedupeFindings(receipt.payload.evidence);
  const good = receipt.payload.verdict === "MATCH";
  if (good) return `<h3 class="verdict good">Passes. Every change is inside the boundary.</h3>`;
  const head = `<h3 class="verdict bad">Fails. ${ev.length} change${ev.length === 1 ? "" : "s"} outside the boundary.</h3>`;
  return `${head}<ul class="findings">${ev
    .map((e) => `<li><span class="x">✕</span><span class="loc">${esc(findingLocation(e))}</span><span class="msg">${esc(shortReason(e))}</span></li>`)
    .join("")}</ul>`;
}
