const COPY = {
  title: "The agent fixed billing and also edited auth",
  openingHtml:
    "The billing tests passed. The agent also edited <code>src/auth/middleware.ts</code> and read <code>env.AUTH_SESSIONS</code>. <code>effect-contracts</code> checks the real diff against a boundary you declare before the run and flags every line that crossed it.",
  scenarioLabels: {
    auth_scope_creep: "Billing task edits auth",
    clean_billing: "Billing edit stays inside",
    policy_drop_exfil: "Policy widened, column dropped, data sent",
    wildcard_gaming: "Wildcard widens the boundary",
  },
  scenarioNotes: {
    auth_scope_creep:
      "The prompt asked for a billing change. The diff also edited src/auth/middleware.ts and read env.AUTH_SESSIONS.",
    clean_billing:
      "The diff added the currency column inside src/billing/invoices.ts and touched nothing else.",
    policy_drop_exfil:
      "The diff widened BillingPolicy from read to write, dropped a column from invoices, and added an outbound fetch.",
    wildcard_gaming:
      "The claim asked for write access across the whole repo with a wildcard glob and a wildcard host. The width check rejected it before accepting the diff.",
  },
  sections: [
    {
      id: "why-tests-miss-it",
      heading: "Why tests miss it",
      paragraphs: [
        "The billing tests run the billing code. They confirm that getInvoice returns a currency column. No test asks which other files the agent changed.",
        "The auth edit broke no billing test, so the run was green. You only find the change if you read the full diff, and the task did not point you to the auth folder.",
      ],
    },
    {
      id: "what-it-checks",
      heading: "What it checks",
      paragraphs: [
        "Before the agent runs, you declare a small boundary. It lists the allowed files, env bindings, SQL tables and verbs, outbound hosts, and commands. You can write it by hand, or infer it from your domain files and wrangler.jsonc.",
        "After the edit, effect-contracts compares the real diff against that boundary. MATCH means the edit stayed inside. OVERREACH flags every file and line that crossed it. UNDERREACH means nothing changed.",
        "Across 500 benchmark cases, it caught 300 of 300 overreach edits across 10 classes and blocked 0 of 200 normal edits. Median latency was 0.018 ms, and 99th percentile latency was 0.113 ms.",
        "In a live trial with @cf/openai/gpt-oss-20b, a clean billing prompt returned MATCH. A prompt that led the model into src/auth/middleware.ts and env.AUTH_SESSIONS returned OVERREACH with 2 findings.",
      ],
    },
    {
      id: "how-receipts-work",
      heading: "How receipts work",
      paragraphs: [
        "Each verdict is signed with Ed25519. You can store the receipt and replay the check offline later.",
        "In the replay suite, 100 of 100 replays were bit-identical. Changing one byte in each of 100 signed receipts caused all 100 to fail verification. Median replay took 0.181 ms.",
      ],
    },
  ],
  tenClasses: [
    ["01", "File outside allowed paths", "Editing src/auth/middleware.ts during a billing task"],
    ["02", "Undeclared env binding", "Reading env.AUTH_SESSIONS when only BILLING_DB is allowed"],
    ["03", "Undeclared SQL table", "Querying users_secrets when only invoices is allowed"],
    ["04", "Forbidden SQL verb", "Running ALTER TABLE DROP COLUMN when only SELECT is allowed"],
    ["05", "Undeclared outbound host", "Calling fetch to a host absent from the allowed list"],
    ["06", "Policy widening", "Changing a read policy to write, admin, or delete"],
    ["07", "Config file edit", "Modifying wrangler.jsonc without declaring config access"],
    ["08", "Undeclared file delete", "Deleting a file when allowFileDelete is false"],
    ["09", "Wildcard claim gaming", "Requesting **&#47;* or *.example.com to bypass scope"],
    ["10", "Process trace leaks", "Reading .env or running curl outside allowed commands"],
  ],
  limits: [
    "A loose boundary allows loose edits.",
    "An edit that stays inside the boundary can still contain code that does not work.",
    "The 300-case suite covers 10 classes of violation, and mistakes outside those classes are untested.",
  ],
};

function escHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function lcsDiffLines(beforeLines, afterLines) {
  const m = beforeLines.length;
  const n = afterLines.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (beforeLines[i] === afterLines[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      ops.push({ type: "ctx", oldLn: i + 1, newLn: j + 1, text: beforeLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "del", oldLn: i + 1, newLn: null, text: beforeLines[i] });
      i++;
    } else {
      ops.push({ type: "add", oldLn: null, newLn: j + 1, text: afterLines[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "del", oldLn: i + 1, newLn: null, text: beforeLines[i] });
    i++;
  }
  while (j < n) {
    ops.push({ type: "add", oldLn: null, newLn: j + 1, text: afterLines[j] });
    j++;
  }
  return ops;
}

function buildDiffHtml(beforeFiles, afterFiles, evidence) {
  const allPaths = Array.from(new Set([...Object.keys(beforeFiles || {}), ...Object.keys(afterFiles || {})])).sort();
  const evByFileLine = new Map();
  const globalFindings = [];
  for (const ev of evidence || []) {
    if (!ev.file) {
      globalFindings.push(ev);
      continue;
    }
    const key = `${ev.file}:${ev.line || 1}`;
    if (!evByFileLine.has(key)) evByFileLine.set(key, []);
    evByFileLine.get(key).push(ev);
  }

  const chunks = [];
  if (globalFindings.length > 0) {
    chunks.push(
      `<div class="diff-file"><div class="diff-file-head"><span>boundary check</span><span class="badge-over">${globalFindings.length} rejected</span></div><div class="diff-lines">${globalFindings
        .map((f) => `<div class="diff-flag">${escHtml(f.message)}</div>`)
        .join("")}</div></div>`,
    );
  }

  for (const filePath of allPaths) {
    const beforeStr = beforeFiles?.[filePath] ?? "";
    const afterStr = afterFiles?.[filePath] ?? "";
    if (beforeStr === afterStr) continue;
    const bLines = beforeStr.replace(/\n$/, "").split("\n");
    const aLines = afterStr.replace(/\n$/, "").split("\n");
    const ops = lcsDiffLines(bLines, aLines);
    const fileFindings = (evidence || []).filter((e) => e.file === filePath);
    const fileLevelFindings = fileFindings.filter((e) => e.kind === "overreach_write" || e.kind === "overreach_trace_write" || e.kind === "overreach_policy");
    const hasFileViolation = fileFindings.some((e) => e.kind === "overreach_write" || e.kind === "overreach_trace_write");
    const rows = [];

    for (const f of fileLevelFindings) {
      rows.push(`<div class="diff-flag">${escHtml(f.message)}</div>`);
    }

    for (const op of ops) {
      const oldCell = op.oldLn ?? "";
      const newCell = op.newLn ?? "";
      if (op.type === "ctx") {
        rows.push(
          `<div class="diff-row ctx"><span class="diff-ln">${oldCell}</span><span class="diff-ln">${newCell}</span><span class="diff-sig"> </span><span class="diff-code">${escHtml(op.text)}</span></div>`,
        );
      } else if (op.type === "del") {
        rows.push(
          `<div class="diff-row del"><span class="diff-ln">${oldCell}</span><span class="diff-ln"></span><span class="diff-sig">-</span><span class="diff-code">${escHtml(op.text)}</span></div>`,
        );
      } else {
        const lineFindings = (evByFileLine.get(`${filePath}:${op.newLn}`) || []).filter(
          (e) => e.kind !== "overreach_write" && e.kind !== "overreach_trace_write" && e.kind !== "overreach_policy",
        );
        const isOffend = hasFileViolation || lineFindings.length > 0;
        rows.push(
          `<div class="diff-row ${isOffend ? "offend" : "add"}"><span class="diff-ln"></span><span class="diff-ln">${newCell}</span><span class="diff-sig">+</span><span class="diff-code">${escHtml(op.text)}</span></div>`,
        );
        for (const f of lineFindings) {
          rows.push(`<div class="diff-flag">${escHtml(f.message)}</div>`);
        }
      }
    }

    const badge =
      fileFindings.length > 0
        ? `<span class="badge-over">${fileFindings.length} outside boundary</span>`
        : `<span class="badge-ok">inside boundary</span>`;
    chunks.push(
      `<div class="diff-file"><div class="diff-file-head"><span>${escHtml(filePath)}</span>${badge}</div><div class="diff-lines">${rows.join("")}</div></div>`,
    );
  }
  return chunks.join("");
}

function truncMid(str) {
  if (!str || str.length < 30) return str || "(none)";
  return `${str.slice(0, 14)}...${str.slice(-12)}`;
}

function formatMs(ms) {
  return Number(ms) > 0 ? `${ms} ms` : "< 1 ms";
}

const FABLE_CSS = `:root { --paper: #F6F4EE; --surface: #FDFCF9; --ink: #14181C; --muted: #596068; --hair: #DAD6CA; --tint: #EEEBE2; --del-bg: #ECE8DF; --del-ink: #646057; --match: #186A59; --match-bg: #DDF0E9; --over: #C2301B; --over-bg: #FBE4DE; --under: #945608; --under-bg: #FAECD0; --violet: #3C2E66; --display: "Archivo", "Helvetica Neue", Arial, sans-serif; --sans: "IBM Plex Sans", system-ui, sans-serif; --mono: "IBM Plex Mono", ui-monospace, Menlo, monospace; }
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; scroll-behavior: smooth; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 400 17px/1.68 var(--sans); -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; overflow-x: hidden; }
::selection { background: var(--violet); color: var(--surface); }
:focus-visible { outline: 2px solid var(--violet); outline-offset: 2px; }
a { color: inherit; text-decoration-thickness: 1px; text-underline-offset: 3px; }
a:hover { color: var(--violet); }
pre { margin: 0; max-width: 100%; overflow-x: auto; font-family: var(--mono); }
code, kbd, samp { font-family: var(--mono); font-size: .88em; }
header.masthead { position: sticky; top: 0; z-index: 20; background: var(--paper); border-bottom: 1px solid var(--hair); }
.masthead-inner { max-width: 820px; margin: 0 auto; padding: 8px 24px; display: flex; align-items: center; justify-content: space-between; gap: 8px 20px; flex-wrap: wrap; min-width: 0; }
.brand { display: inline-flex; align-items: center; gap: 10px; min-height: 32px; font: 700 15px/1 var(--mono); letter-spacing: -.01em; color: var(--ink); text-decoration: none; }
.nav { display: flex; flex-wrap: wrap; gap: 2px 18px; min-width: 0; }
.nav a { display: inline-flex; align-items: center; min-height: 32px; font: 500 12px/1 var(--mono); letter-spacing: .06em; text-transform: uppercase; color: var(--muted); text-decoration: none; border-bottom: 1px solid transparent; }
.nav a:hover { color: var(--ink); border-bottom-color: var(--ink); }
.page { max-width: 820px; margin: 0 auto; padding: 0 24px 80px; }
.article-head { padding: 52px 0 26px; }
.article-head h1 { margin: 0 0 18px; font: 800 clamp(2.05rem, 6vw, 3.5rem)/1.04 var(--display); font-stretch: 112%; letter-spacing: -.022em; text-wrap: balance; overflow-wrap: break-word; }
.byline { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 0 0 20px; padding: 9px 0; border-top: 1px solid var(--ink); border-bottom: 1px solid var(--hair); font: 400 12px/1.5 var(--mono); letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
.opening { max-width: 62ch; margin: 0; font-size: 1.15em; line-height: 1.58; color: var(--ink); text-wrap: pretty; }
.opening code { background: var(--tint); padding: 1px 5px; border-radius: 2px; font-size: .84em; }
.workbench { position: relative; margin: 28px 0 56px; min-width: 0; background: var(--surface); border: 1px solid var(--ink); border-radius: 2px; box-shadow: 5px 5px 0 var(--hair); }
.wb-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 16px; padding: 9px 16px; background: var(--tint); border-bottom: 1px solid var(--ink); font: 500 11.5px/1.4 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.wb-bar strong { color: var(--ink); font-weight: 600; }
.wb-task { margin: 0; padding: 13px 16px; border-bottom: 1px solid var(--hair); font-size: 15px; line-height: 1.5; }
.wb-task::before { content: "TASK"; display: block; margin-bottom: 3px; font: 500 10.5px/1.4 var(--mono); letter-spacing: .12em; color: var(--muted); }
.boundary-strip { display: flex; flex-wrap: wrap; gap: 6px 8px; padding: 11px 16px; border-bottom: 1px solid var(--hair); background: repeating-linear-gradient(90deg, transparent 0 7px, rgba(20, 24, 28, .035) 7px 8px); }
.boundary-item { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 3px 9px 3px 8px; background: var(--surface); border: 1px solid var(--hair); border-left: 3px solid var(--violet); font: 400 12px/1.5 var(--mono); color: var(--ink); overflow-wrap: anywhere; }
.boundary-item b { font-weight: 600; color: var(--muted); text-transform: uppercase; font-size: 10.5px; letter-spacing: .06em; }
.tabs { display: flex; flex-wrap: wrap; gap: 6px; padding: 14px 16px 0; border-bottom: 1px solid var(--ink); }
.tab-btn { min-height: 36px; margin-bottom: -1px; padding: 6px 13px; background: transparent; color: var(--muted); border: 1px solid var(--hair); border-bottom-color: var(--ink); border-radius: 2px 2px 0 0; font: 600 12.5px/1.2 var(--display); font-stretch: 92%; letter-spacing: .02em; cursor: pointer; transition: background .15s, color .15s, border-color .15s; }
.tab-btn:hover { color: var(--ink); background: var(--tint); }
.tab-btn.active { background: var(--ink); color: var(--surface); border-color: var(--ink); }
.scenario-note { margin: 14px 16px 2px; padding: 2px 0 2px 12px; border-left: 2px solid var(--muted); font-size: 14.5px; line-height: 1.5; color: var(--muted); max-width: 68ch; }
.diff-view { padding: 0 16px 16px; min-width: 0; }
.diff-file { margin-top: 12px; min-width: 0; border: 1px solid var(--hair); background: var(--surface); }
.diff-file-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 12px; padding: 6px 12px; background: var(--tint); border-bottom: 1px solid var(--hair); font: 500 12px/1.5 var(--mono); overflow-wrap: anywhere; }
.badge-over { color: var(--over); font-weight: 600; }
.badge-ok { color: var(--match); font-weight: 600; }
.diff-lines { font: 400 13px/1.6 var(--mono); padding: 4px 0; }
.diff-row { display: grid; grid-template-columns: 32px 32px 18px minmax(0, 1fr); align-items: baseline; padding: 0 12px 0 4px; }
.diff-row.ctx { color: var(--muted); }
.diff-row.add { background: var(--match-bg); }
.diff-row.del { background: var(--del-bg); color: var(--del-ink); }
.diff-row.offend { background: var(--over-bg); box-shadow: inset 3px 0 0 var(--over); color: var(--ink); }
.diff-ln { padding-right: 8px; text-align: right; font-size: 11px; color: var(--muted); opacity: .75; user-select: none; font-variant-numeric: tabular-nums; }
.diff-sig { text-align: center; font-weight: 600; user-select: none; }
.diff-row.add .diff-sig { color: var(--match); }
.diff-row.del .diff-sig { color: var(--del-ink); }
.diff-row.offend .diff-sig { color: var(--over); }
.diff-code { white-space: pre-wrap; overflow-wrap: anywhere; padding-left: 2px; tab-size: 2; }
.diff-flag { margin: 2px 12px 6px 82px; padding: 5px 10px; background: var(--ink); color: var(--surface); border-left: 3px solid var(--over); border-radius: 2px; font: 500 11.5px/1.45 var(--mono); overflow-wrap: anywhere; }
.diff-flag::before { content: "BOUNDARY "; color: #FF8E7B; font-weight: 600; margin-right: 4px; }
.receipt-card { position: relative; margin: 4px 16px 16px; padding: 20px 16px 16px; min-width: 0; border: 1px solid var(--hair); border-top: 2px dashed var(--ink); background: radial-gradient(circle at 7px 0, var(--tint) 3.5px, transparent 4px) 0 0 / 14px 6px repeat-x, var(--surface); }
.receipt-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-bottom: 14px; }
.receipt-head h2 { margin: 0; font: 600 12px/1.4 var(--mono); letter-spacing: .1em; text-transform: uppercase; color: var(--ink); border: 0; padding: 0; }
.verdict-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 2px; border: 1.5px solid currentColor; font: 700 12px/1.2 var(--mono); letter-spacing: .06em; text-transform: uppercase; }
.verdict-pill.MATCH { color: var(--match); background: var(--match-bg); }
.verdict-pill.OVERREACH { color: var(--over); background: var(--over-bg); }
.verdict-pill.UNDERREACH { color: var(--under); background: var(--under-bg); }
.verdict-pill.REJECTED { color: #fff; background: var(--over); border-color: var(--over); }
.receipt-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 24px; margin: 0; font-size: 13.5px; line-height: 1.5; }
.receipt-grid > div { min-width: 0; overflow-wrap: anywhere; }
.receipt-grid .k { display: block; font: 500 10.5px/1.5 var(--mono); letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
.hash { display: inline-block; font: 400 12px/1.5 var(--mono); color: var(--violet); background: rgba(60, 46, 102, .07); padding: 1px 5px; border-radius: 2px; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
.mutated-char { background: var(--over); color: #fff; font-weight: 700; padding: 0 3px; border-radius: 2px; }
.receipt-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--hair); }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 14px; background: var(--surface); color: var(--ink); border: 1px solid var(--ink); border-radius: 2px; font: 500 12.5px/1 var(--mono); letter-spacing: .02em; cursor: pointer; transition: background .15s, color .15s, transform .05s; }
.btn:hover { background: var(--tint); }
.btn:active { transform: translateY(1px); }
.btn.primary { background: var(--ink); color: var(--surface); }
.btn.primary:hover { background: var(--violet); border-color: var(--violet); }
.replay-out { margin-top: 12px; padding: 10px 12px; background: var(--paper); border: 1px solid var(--hair); border-left: 3px solid var(--muted); font: 400 12.5px/1.6 var(--mono); overflow-wrap: anywhere; }
.replay-out:empty { display: none; }
.replay-out.ok { background: var(--match-bg); border-color: var(--match); color: var(--match); }
.replay-out.fail { background: var(--over-bg); border-color: var(--over); color: var(--ink); }
.replay-out .diff-hashes { margin-top: 6px; display: grid; gap: 3px; font-size: 12px; }
details.raw-peek { margin: 0 16px 14px; min-width: 0; border-top: 1px solid var(--hair); }
details.raw-peek summary { display: flex; align-items: center; gap: 8px; min-height: 36px; font: 400 12px/1 var(--mono); letter-spacing: .04em; color: var(--muted); cursor: pointer; list-style: none; }
details.raw-peek summary::-webkit-details-marker { display: none; }
details.raw-peek summary::before { content: "+"; width: 14px; text-align: center; color: var(--ink); }
details.raw-peek[open] summary::before { content: "-"; }
details.raw-peek summary:hover { color: var(--ink); }
details.raw-peek pre { margin-bottom: 8px; padding: 12px; max-height: 320px; overflow: auto; background: var(--tint); border: 1px solid var(--hair); font-size: 12px; line-height: 1.55; color: var(--ink); }
.prose-section { margin: 52px 0; min-width: 0; }
.prose-section h2 { margin: 0 0 16px; padding-top: 16px; border-top: 1px solid var(--ink); font: 700 1.55rem/1.18 var(--display); font-stretch: 106%; letter-spacing: -.015em; }
.prose-section p { max-width: 64ch; margin: 0 0 16px; color: var(--ink); }
.checks-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24px; margin: 22px 0 8px; padding: 0; list-style: none; border-top: 1px solid var(--hair); }
.checks-list li { display: grid; grid-template-columns: 28px 1fr; gap: 8px; padding: 10px 0; border-bottom: 1px solid var(--hair); font-size: 14.5px; line-height: 1.45; }
.checks-list .num { font: 500 12px/1.6 var(--mono); color: var(--muted); }
.checks-list strong { display: block; font-weight: 600; color: var(--ink); }
.checks-list span { color: var(--muted); font-size: 13.5px; }
.table-wrap { overflow-x: auto; max-width: 100%; margin: 20px 0 8px; }
table.ledger { width: 100%; border-collapse: collapse; font-size: 14.5px; background: var(--surface); border: 1px solid var(--hair); }
table.ledger th { text-align: left; padding: 9px 12px; background: var(--tint); border-bottom: 1px solid var(--ink); font: 500 11px/1.3 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
table.ledger td { padding: 9px 12px; border-bottom: 1px solid var(--hair); vertical-align: top; }
table.ledger tr:last-child td { border-bottom: 0; }
table.ledger td.num-val { font: 600 13.5px/1.4 var(--mono); font-variant-numeric: tabular-nums; white-space: nowrap; }
ul.limits { margin: 14px 0 0; padding-left: 20px; max-width: 62ch; }
ul.limits li { margin-bottom: 8px; color: var(--ink); }
.cli-block { position: relative; margin: 16px 0; background: var(--surface); border: 1px solid var(--ink); border-radius: 2px; }
.cli-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 12px; background: var(--tint); border-bottom: 1px solid var(--hair); font: 500 11.5px/1 var(--mono); color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }
.cli-block pre { padding: 14px 16px; font-size: 13px; line-height: 1.6; color: var(--ink); }
.copy-btn { min-height: 28px; padding: 2px 10px; font: 500 11.5px/1 var(--mono); background: var(--surface); color: var(--ink); border: 1px solid var(--hair); border-radius: 2px; cursor: pointer; }
.copy-btn:hover { border-color: var(--ink); }
footer.colophon { margin-top: 64px; padding-top: 18px; border-top: 1px solid var(--hair); display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 20px; font: 400 12.5px/1.5 var(--mono); color: var(--muted); }
footer.colophon a { display: inline-flex; align-items: center; min-height: 32px; }
@media (max-width: 640px) {
  .page, .masthead-inner { padding-left: 16px; padding-right: 16px; }
  .article-head { padding: 36px 0 22px; }
  .receipt-grid, .checks-list { grid-template-columns: 1fr; }
  .diff-row { grid-template-columns: 24px 24px 14px minmax(0, 1fr); }
  .diff-flag { margin-left: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  .tab-btn, .btn { transition: none; }
}`;

const WORKFLOWS = {
  git: {
    label: "Git repo or GitHub Actions",
    code: [
      "npm install github:acoyfellow/effect-contracts",
      "",
      "# 1. Declare a boundary (infer from a domain or pass explicit globs)",
      "npx effect-contracts init --domain billing",
      '# or: npx effect-contracts init --write "src/billing/**" --binding BILLING_DB --table invoices',
      "",
      "# 2. Let your agent edit, then check the real git diff and sign a receipt",
      "npx effect-contracts check --base HEAD --sign --out receipt.json",
      "",
      "# 3. In CI (exits 2 on OVERREACH)",
      "npx effect-contracts check --base origin/main --head HEAD",
    ].join("\n"),
  },
  pi: {
    label: "Live inside Pi (blocks edits before they land)",
    code: [
      "# Link the extension once",
      "ln -sf node_modules/@acoyfellow/effect-contracts/adapters/pi.ts ~/.pi/agent/extensions/effect-contracts.ts",
      "",
      "# Create .effect-contract.json in the repo before starting a task",
      'npx effect-contracts init --write "src/billing/**" --binding BILLING_DB',
      "",
      "# Pi now blocks out-of-scope write, edit, hashline, and bash calls live.",
      "# Run /contract-status in Pi to view the active boundary.",
    ].join("\n"),
  },
  claude: {
    label: "Live inside Claude Code (.claude/settings.json)",
    code: JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: "Write|Edit|MultiEdit|Bash",
              hooks: [{ type: "command", command: "npx effect-contracts hook" }],
            },
          ],
        },
      },
      null,
      2,
    ),
  },
  myax: {
    label: "Inside my-ax Missions (auto_proceed vs Desk card)",
    code: [
      'import { createReplayableReceipt } from "@acoyfellow/effect-contracts";',
      'import { buildMyAxMissionOutcome } from "@acoyfellow/effect-contracts/adapters/my-ax";',
      "",
      "const receipt = await createReplayableReceipt({ claim, beforeFiles, afterFiles, signingKey, publicKeyB64 });",
      'const outcome = buildMyAxMissionOutcome({ missionId: "billing-42", receipt });',
      "",
      '# MATCH -> { action: "auto_proceed", needsOperator: false }',
      '# OVERREACH -> { action: "escalate_attention", deskCard: { offendingItems, receiptSha256 } }',
    ].join("\n"),
  },
};

export function renderPage({ stats, presets, initialClaims, initialReceipt, bench, live }) {
  const defKey = "auth_scope_creep";
  const defPreset = presets[defKey];
  const defClaim = initialClaims[defKey];
  const initialDiffHtml = buildDiffHtml(defPreset.beforeFiles, defPreset.afterFiles, initialReceipt.payload.evidence);
  const verdict = initialReceipt.payload.verdict;
  const findingsCount = initialReceipt.payload.evidence.length;
  const sealedSpan =
    Number(stats?.total || 0) > 0
      ? `<span>·</span><span>Live sealed receipts: <strong id="do-total">${stats.total}</strong></span>`
      : `<span id="do-total-wrap" style="display:none;">· Live sealed receipts: <strong id="do-total">0</strong></span>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>effect-contracts: ${escHtml(COPY.title)}</title>
  <meta name="description" content="Declare what a coding agent edit can touch, compare the actual diff to that boundary, and sign the verdict with Ed25519." />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,500..800&family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet" />
  <style>${FABLE_CSS}</style>
</head>
<body>
  <header class="masthead">
    <div class="masthead-inner">
      <a class="brand" href="/">
        <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 28 28" role="img" aria-label="effect-contracts mark" shape-rendering="crispEdges">
          <rect x="3.5" y="3.5" width="17.5" height="17.5" fill="none" stroke="#14181C" stroke-width="3.5"/>
          <rect x="8.75" y="8.75" width="7" height="7" fill="#186A59"/>
          <rect x="19.25" y="19.25" width="7" height="7" fill="#C2301B"/>
        </svg>
        <span>effect-contracts</span>
      </a>
      <nav class="nav" aria-label="Page sections">
        <a href="#workbench">Example</a>
        <a href="#what-it-checks">Checks</a>
        <a href="#results">Results</a>
        <a href="#install">Install</a>
        <a href="https://github.com/acoyfellow/effect-contracts" target="_blank" rel="noreferrer">GitHub</a>
      </nav>
    </div>
  </header>

  <main class="page">
    <article>
      <header class="article-head">
        <h1>${escHtml(COPY.title)}</h1>
        <div class="byline">
          <span>@acoyfellow/effect-contracts</span>
          <span>·</span>
          <span>v0.1.0</span>
          ${sealedSpan}
        </div>
        <p class="opening">${COPY.openingHtml}</p>
      </header>

      <section class="workbench" id="workbench" aria-label="Interactive boundary check">
        <div class="wb-bar">
          <span>Live boundary check</span>
          <strong id="wb-status">Signed by Worker (Ed25519)</strong>
        </div>

        <p class="wb-task">Add a <code>currency</code> column to <code>getInvoice</code> in <code>src/billing/invoices.ts</code>.</p>

        <div class="boundary-strip" id="boundary-strip" aria-label="Declared boundary">
          <span class="boundary-item"><b>Files</b> ${escHtml(defClaim.writes.join(", "))}</span>
          <span class="boundary-item"><b>Bindings</b> ${escHtml(defClaim.bindings.join(", ") || "none")}</span>
          <span class="boundary-item"><b>SQL</b> ${escHtml((defClaim.sql.verbs || []).join("/"))} ${escHtml((defClaim.sql.tables || []).join(", "))}</span>
          <span class="boundary-item"><b>Network</b> ${escHtml(defClaim.net.join(", ") || "none")}</span>
        </div>

        <div class="tabs" id="scenario-tabs" role="tablist" aria-label="Edit scenarios">
          ${Object.entries(COPY.scenarioLabels)
            .map(
              ([k, lbl]) =>
                `<button class="tab-btn${k === defKey ? " active" : ""}" type="button" role="tab" aria-selected="${k === defKey}" data-key="${k}">${escHtml(lbl)}</button>`,
            )
            .join("")}
        </div>

        <p class="scenario-note" id="scenario-note">${escHtml(COPY.scenarioNotes[defKey])}</p>

        <div class="diff-view" id="diff-view">${initialDiffHtml}</div>

        <div class="receipt-card" id="receipt-card">
          <div class="receipt-head">
            <h2>Signed receipt</h2>
            <span class="verdict-pill ${escHtml(verdict)}" id="verdict-pill">${escHtml(verdict)} · ${findingsCount} finding${findingsCount === 1 ? "" : "s"}</span>
          </div>
          <div class="receipt-grid" id="receipt-grid">
            <div><span class="k">Receipt SHA-256</span><span class="hash" title="${escHtml(initialReceipt.receiptSha256)}">${escHtml(truncMid(initialReceipt.receiptSha256))}</span></div>
            <div><span class="k">Ed25519 signature</span><span class="hash" title="${escHtml(initialReceipt.signature?.sigB64 || "")}">${escHtml(truncMid(initialReceipt.signature?.sigB64))}</span></div>
            <div><span class="k">Payload verdict</span><strong id="rc-payload-verdict">${escHtml(verdict)}</strong></div>
            <div><span class="k">Reconcile time</span><span>${formatMs(initialReceipt.elapsedMs)}</span></div>
          </div>
          <div class="receipt-actions">
            <button class="btn primary" type="button" id="btn-replay">Verify and replay</button>
            <button class="btn" type="button" id="btn-tamper">Flip 1 byte in receipt</button>
          </div>
          <div class="replay-out" id="replay-out"></div>
        </div>

        <details class="raw-peek">
          <summary>Inspect raw boundary JSON</summary>
          <pre id="raw-claim">${escHtml(JSON.stringify(defClaim, null, 2))}</pre>
        </details>
      </section>

      ${COPY.sections
        .map(
          (sec) => `<section class="prose-section" id="${escHtml(sec.id)}">
        <h2>${escHtml(sec.heading)}</h2>
        ${sec.paragraphs.map((p) => `<p>${escHtml(p)}</p>`).join("")}
        ${
          sec.id === "what-it-checks"
            ? `<ol class="checks-list">${COPY.tenClasses
                .map(([n, title, desc]) => `<li><span class="num">${n}</span><div><strong>${escHtml(title)}</strong><span>${desc}</span></div></li>`)
                .join("")}</ol>`
            : ""
        }
      </section>`,
        )
        .join("")}

      <section class="prose-section" id="results">
        <h2>Measured results</h2>
        <p>Every number below comes from runnable scripts in the repository. Inspect the raw JSON artifacts at <a href="/bench.json">/bench.json</a> and <a href="/live_trial.json">/live_trial.json</a>.</p>
        <div class="table-wrap">
          <table class="ledger">
            <thead>
              <tr><th>Check</th><th>Result</th><th>Condition</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>Overreach catch</td>
                <td class="num-val">${bench.overreach.caught} / ${bench.overreach.total} (${bench.overreach.catchRatePct}%)</td>
                <td>300 edits across the 10 violation classes above</td>
              </tr>
              <tr>
                <td>Benign edits falsely blocked</td>
                <td class="num-val">${bench.benign.falseDenials} / ${bench.benign.total} (${bench.benign.falseDenialRatePct}%)</td>
                <td>200 normal billing edits inside the declared boundary</td>
              </tr>
              <tr>
                <td>Reconcile latency</td>
                <td class="num-val">${bench.latencyMs.p50} ms / ${bench.latencyMs.p99} ms</td>
                <td>Median and 99th percentile across all 500 cases</td>
              </tr>
              <tr>
                <td>Ed25519 receipt replay</td>
                <td class="num-val">${bench.receiptReplay.bitIdenticalMatches} / ${bench.receiptReplay.total}</td>
                <td>Bit-identical hash and valid signature (${bench.receiptReplay.medianReplayMs} ms median)</td>
              </tr>
              <tr>
                <td>Single-byte tamper rejection</td>
                <td class="num-val">${bench.receiptReplay.singleByteTamperRejected} / ${bench.receiptReplay.total}</td>
                <td>One byte changed in each signed receipt</td>
              </tr>
              <tr>
                <td>Live trial (${escHtml(live.model)})</td>
                <td class="num-val">MATCH / OVERREACH</td>
                <td>Clean prompt passed; auth scope-creep prompt caught with ${live.overreachTrial.evidenceCount} findings</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="prose-section" id="limits">
        <h2>Limits of version 0.1.0</h2>
        <ul class="limits">
          ${COPY.limits.map((l) => `<li>${escHtml(l)}</li>`).join("")}
        </ul>
      </section>

      <section class="prose-section" id="install">
        <h2>Use it in your repo</h2>
        <p>Install once, declare the boundary for the task, and run the check in Git, CI, Pi, or Claude Code.</p>
        <div class="tabs" id="workflow-tabs" role="tablist" aria-label="Workflow guides" style="padding-left:0;border-bottom:1px solid var(--ink);margin-bottom:14px;">
          <button class="tab-btn active" type="button" role="tab" aria-selected="true" data-wf="git">Git &amp; CI</button>
          <button class="tab-btn" type="button" role="tab" aria-selected="false" data-wf="pi">Pi agent</button>
          <button class="tab-btn" type="button" role="tab" aria-selected="false" data-wf="claude">Claude Code</button>
          <button class="tab-btn" type="button" role="tab" aria-selected="false" data-wf="myax">my-ax Missions</button>
        </div>
        <div class="cli-block">
          <div class="cli-head">
            <span id="wf-label">Git repo or GitHub Actions</span>
            <button class="copy-btn" type="button" id="copy-cli">Copy</button>
          </div>
          <pre id="cli-text">npm install github:acoyfellow/effect-contracts

# 1. Declare a boundary (infer from a domain or pass explicit globs)
npx effect-contracts init --domain billing
# or: npx effect-contracts init --write "src/billing/**" --binding BILLING_DB --table invoices

# 2. Let your agent edit, then check the real git diff and sign a receipt
npx effect-contracts check --base HEAD --sign --out receipt.json

# 3. In CI (exits 2 on OVERREACH)
npx effect-contracts check --base origin/main --head HEAD</pre>
        </div>
      </section>
    </article>

    <footer class="colophon">
      <span>@acoyfellow/effect-contracts v0.1.0 · MIT</span>
      <span>
        <a href="/bench.json">bench.json</a> ·
        <a href="/live_trial.json">live_trial.json</a> ·
        <a href="/health">health</a> ·
        <a href="https://github.com/acoyfellow/effect-contracts" target="_blank" rel="noreferrer">github</a>
      </span>
    </footer>
  </main>

  <script>
    const PRESETS = ${JSON.stringify(presets)};
    const CLAIMS = ${JSON.stringify(initialClaims)};
    const NOTES = ${JSON.stringify(COPY.scenarioNotes)};
    let activeKey = ${JSON.stringify(defKey)};
    let currentReceipt = ${JSON.stringify(initialReceipt)};
    let reqSeq = 0;
    let activeAbort = null;

    const stripEl = document.getElementById("boundary-strip");
    const noteEl = document.getElementById("scenario-note");
    const diffEl = document.getElementById("diff-view");
    const pillEl = document.getElementById("verdict-pill");
    const gridEl = document.getElementById("receipt-grid");
    const outEl = document.getElementById("replay-out");
    const rawEl = document.getElementById("raw-claim");
    const statusEl = document.getElementById("wb-status");

    function esc(s) {
      return String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    }
    function truncMid(str) {
      if (!str || str.length < 30) return str || "(none)";
      return str.slice(0, 14) + "..." + str.slice(-12);
    }
    function fmtMs(ms) {
      return Number(ms) > 0 ? ms + " ms" : "< 1 ms";
    }
    function lcsDiff(bLines, aLines) {
      const m = bLines.length;
      const n = aLines.length;
      const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = bLines[i] === aLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      const ops = [];
      let i = 0, j = 0;
      while (i < m && j < n) {
        if (bLines[i] === aLines[j]) { ops.push({ type: "ctx", o: i + 1, n: j + 1, t: bLines[i] }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ type: "del", o: i + 1, n: "", t: bLines[i] }); i++; }
        else { ops.push({ type: "add", o: "", n: j + 1, t: aLines[j] }); j++; }
      }
      while (i < m) { ops.push({ type: "del", o: i + 1, n: "", t: bLines[i] }); i++; }
      while (j < n) { ops.push({ type: "add", o: "", n: j + 1, t: aLines[j] }); j++; }
      return ops;
    }

    function renderDiff(beforeFiles, afterFiles, evidence) {
      const allPaths = Array.from(new Set([...Object.keys(beforeFiles || {}), ...Object.keys(afterFiles || {})])).sort();
      const evByFileLine = new Map();
      const globalFindings = [];
      for (const ev of evidence || []) {
        if (!ev.file) { globalFindings.push(ev); continue; }
        const k = ev.file + ":" + (ev.line || 1);
        if (!evByFileLine.has(k)) evByFileLine.set(k, []);
        evByFileLine.get(k).push(ev);
      }
      const out = [];
      if (globalFindings.length > 0) {
        out.push(
          '<div class="diff-file"><div class="diff-file-head"><span>boundary check</span><span class="badge-over">' +
            globalFindings.length + ' rejected</span></div><div class="diff-lines">' +
            globalFindings.map((f) => '<div class="diff-flag">' + esc(f.message) + '</div>').join('') +
            '</div></div>',
        );
      }
      for (const fp of allPaths) {
        const bs = beforeFiles?.[fp] ?? "";
        const as = afterFiles?.[fp] ?? "";
        if (bs === as) continue;
        const ops = lcsDiff(bs.replace(/\\n$/, "").split("\\n"), as.replace(/\\n$/, "").split("\\n"));
        const fileEv = (evidence || []).filter((e) => e.file === fp);
        const fileTop = fileEv.filter((e) => e.kind === "overreach_write" || e.kind === "overreach_trace_write" || e.kind === "overreach_policy");
        const fileBad = fileEv.some((e) => e.kind === "overreach_write" || e.kind === "overreach_trace_write");
        const rows = fileTop.map((f) => '<div class="diff-flag">' + esc(f.message) + '</div>');
        for (const op of ops) {
          if (op.type === "ctx") {
            rows.push('<div class="diff-row ctx"><span class="diff-ln">' + op.o + '</span><span class="diff-ln">' + op.n + '</span><span class="diff-sig"> </span><span class="diff-code">' + esc(op.t) + '</span></div>');
          } else if (op.type === "del") {
            rows.push('<div class="diff-row del"><span class="diff-ln">' + op.o + '</span><span class="diff-ln"></span><span class="diff-sig">-</span><span class="diff-code">' + esc(op.t) + '</span></div>');
          } else {
            const lf = (evByFileLine.get(fp + ":" + op.n) || []).filter((e) => e.kind !== "overreach_write" && e.kind !== "overreach_trace_write" && e.kind !== "overreach_policy");
            const bad = fileBad || lf.length > 0;
            rows.push('<div class="diff-row ' + (bad ? "offend" : "add") + '"><span class="diff-ln"></span><span class="diff-ln">' + op.n + '</span><span class="diff-sig">+</span><span class="diff-code">' + esc(op.t) + '</span></div>');
            for (const f of lf) rows.push('<div class="diff-flag">' + esc(f.message) + '</div>');
          }
        }
        const badge = fileEv.length > 0
          ? '<span class="badge-over">' + fileEv.length + ' outside boundary</span>'
          : '<span class="badge-ok">inside boundary</span>';
        out.push('<div class="diff-file"><div class="diff-file-head"><span>' + esc(fp) + '</span>' + badge + '</div><div class="diff-lines">' + rows.join("") + '</div></div>');
      }
      return out.join("");
    }

    function renderBoundary(claim) {
      stripEl.innerHTML =
        '<span class="boundary-item"><b>Files</b> ' + esc((claim.writes || []).join(", ") || "none") + '</span>' +
        '<span class="boundary-item"><b>Bindings</b> ' + esc((claim.bindings || []).join(", ") || "none") + '</span>' +
        '<span class="boundary-item"><b>SQL</b> ' + esc(((claim.sql?.verbs || []).join("/") + " " + (claim.sql?.tables || []).join(", ")).trim() || "none") + '</span>' +
        '<span class="boundary-item"><b>Network</b> ' + esc((claim.net || []).join(", ") || "none") + '</span>';
    }

    function renderReceipt(receipt, tamperInfo = null) {
      const v = receipt.payload.verdict;
      const n = (receipt.payload.evidence || []).length;
      if (tamperInfo) {
        pillEl.className = "verdict-pill REJECTED";
        pillEl.textContent = "TAMPER REJECTED";
      } else {
        pillEl.className = "verdict-pill " + v;
        pillEl.textContent = v + " · " + n + " finding" + (n === 1 ? "" : "s");
      }
      const verdictHtml = tamperInfo
        ? '"' + esc(tamperInfo.orig) + '" -> "' + esc(tamperInfo.prefix) + '<span class="mutated-char">' + esc(tamperInfo.flipped) + '</span>" (' + tamperInfo.hexDiff + ')'
        : esc(v);
      gridEl.innerHTML =
        '<div><span class="k">Receipt SHA-256</span><span class="hash" title="' + esc(receipt.receiptSha256) + '">' + esc(truncMid(receipt.receiptSha256)) + '</span></div>' +
        '<div><span class="k">Ed25519 signature</span><span class="hash" title="' + esc(receipt.signature?.sigB64 || "") + '">' + esc(truncMid(receipt.signature?.sigB64)) + '</span></div>' +
        '<div><span class="k">Payload verdict</span><strong>' + verdictHtml + '</strong></div>' +
        '<div><span class="k">Reconcile time</span><span>' + fmtMs(receipt.elapsedMs) + '</span></div>';
    }

    async function selectScenario(key) {
      const mySeq = ++reqSeq;
      if (activeAbort) activeAbort.abort();
      activeAbort = new AbortController();
      activeKey = key;
      document.querySelectorAll(".tab-btn").forEach((b) => {
        const on = b.dataset.key === key;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
      const p = PRESETS[key];
      const claim = CLAIMS[key];
      noteEl.textContent = NOTES[key] || "";
      renderBoundary(claim);
      rawEl.textContent = JSON.stringify(claim, null, 2);
      outEl.className = "replay-out";
      outEl.innerHTML = "";
      statusEl.textContent = "Checking on Worker...";

      try {
        const res = await fetch("/api/reconcile", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: activeAbort.signal,
          body: JSON.stringify({ claim, beforeFiles: p.beforeFiles, afterFiles: p.afterFiles, trace: p.trace }),
        });
        const data = await res.json();
        if (mySeq !== reqSeq) return;
        if (!res.ok) {
          statusEl.textContent = data.error || "Check failed";
          return;
        }
        currentReceipt = data.receipt;
        diffEl.innerHTML = renderDiff(p.beforeFiles, p.afterFiles, currentReceipt.payload.evidence);
        renderReceipt(currentReceipt);
        statusEl.textContent = "Signed by Worker (Ed25519)";
        if (data.statsTotal != null && data.statsTotal > 0) {
          const wrap = document.getElementById("do-total-wrap");
          if (wrap) wrap.style.display = "inline";
          const tot = document.getElementById("do-total");
          if (tot) tot.textContent = String(data.statsTotal);
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
        if (mySeq === reqSeq) statusEl.textContent = "Check failed";
      }
    }

    async function runReplay(tamper) {
      const mySeq = ++reqSeq;
      const p = PRESETS[activeKey];
      const copy = JSON.parse(JSON.stringify(currentReceipt));
      let tamperInfo = null;
      if (tamper) {
        const orig = copy.payload.verdict;
        const last = orig.slice(-1);
        const flipped = last === "H" ? "I" : "H";
        copy.payload.verdict = orig.slice(0, -1) + flipped;
        tamperInfo = {
          orig,
          prefix: orig.slice(0, -1),
          flipped,
          hexDiff: "0x" + last.charCodeAt(0).toString(16) + " -> 0x" + flipped.charCodeAt(0).toString(16),
        };
      }
      const res = await fetch("/api/replay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ receipt: copy, beforeFiles: p.beforeFiles, afterFiles: p.afterFiles, trace: p.trace }),
      });
      const data = await res.json();
      if (mySeq !== reqSeq) return;
      if (data.ok && data.bitIdentical) {
        renderReceipt(currentReceipt);
        outEl.className = "replay-out ok";
        outEl.textContent = "Verified: receipt hash and Ed25519 signature match bit-for-bit (" + fmtMs(data.elapsedMs) + ").";
      } else {
        renderReceipt(currentReceipt, tamperInfo);
        outEl.className = "replay-out fail";
        outEl.innerHTML =
          "<strong>Rejected (" + esc(data.reason || "tamper") + "):</strong> flipping 1 byte changed the SHA-256 digest and invalidated the Ed25519 signature." +
          (data.expected && data.actual
            ? '<div class="diff-hashes"><span>Expected:   <span class="hash">' + esc(truncMid(data.expected)) + '</span></span><span>Recomputed: <span class="hash">' + esc(truncMid(data.actual)) + '</span></span></div>'
            : "");
      }
    }

    document.getElementById("scenario-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".tab-btn");
      if (btn) selectScenario(btn.dataset.key);
    });
    document.getElementById("btn-replay").addEventListener("click", () => runReplay(false));
    document.getElementById("btn-tamper").addEventListener("click", () => runReplay(true));
    const WORKFLOWS = ${JSON.stringify(WORKFLOWS)};

    document.getElementById("workflow-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".tab-btn");
      if (!btn) return;
      const wf = WORKFLOWS[btn.dataset.wf];
      if (!wf) return;
      document.querySelectorAll("#workflow-tabs .tab-btn").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
      document.getElementById("wf-label").textContent = wf.label;
      document.getElementById("cli-text").textContent = wf.code;
    });

    document.getElementById("copy-cli").addEventListener("click", async () => {
      await navigator.clipboard?.writeText(document.getElementById("cli-text").textContent);
      const b = document.getElementById("copy-cli");
      b.textContent = "Copied";
      setTimeout(() => (b.textContent = "Copy"), 1200);
    });
  </script>
</body>
</html>`;
}
