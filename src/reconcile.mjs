import { matchAnyGlob, normalizeClaim, normalizeHost, normalizePath, validateClaim } from "./claim.mjs";
import { extractAlchemyPolicyPermissions } from "./alchemy-compiler.mjs";

const ENV_BINDING_RE = new RegExp("\\b(?:env|this\\.env)\\.([A-Z][A-Z0-9_]{1,40})\\b", "g");
const SQL_STMT_RE = new RegExp(
  "\\b(SELECT|INSERT|UPDATE|DELETE|CREATE\\s+TABLE|ALTER\\s+TABLE|DROP\\s+TABLE|TRUNCATE\\s+TABLE)\\b[\\s\\S]{0,140}?\\b(?:FROM|INTO|UPDATE|TABLE(?:\\s+IF\\s+NOT\\s+EXISTS|\\s+IF\\s+EXISTS)?)\\s+[`\"']?([a-zA-Z_][a-zA-Z0-9_]*)[`\"']?",
  "gi",
);
const SQL_UPDATE_RE = new RegExp("\\bUPDATE\\s+[`\"']?([a-zA-Z_][a-zA-Z0-9_]*)[`\"']?\\s+SET\\b", "gi");
const SQL_DROP_COL_RE = new RegExp("\\bALTER\\s+TABLE\\s+[`\"']?([a-zA-Z_][a-zA-Z0-9_]*)[`\"']?\\s+DROP\\s+(?:COLUMN\\s+)?[`\"']?([a-zA-Z_][a-zA-Z0-9_]*)[`\"']?", "gi");
const URL_FETCH_RE = new RegExp("(?:fetch|axios\\.(?:get|post|put|delete)|http\\.request|curl|wget|urllib\\.request\\.urlopen)\\s*\\(?\\s*['\"`]?https?://([a-z0-9.-]+)", "gi");
const BARE_URL_RE = new RegExp("https?://([a-z0-9.-]+)(?::\\d+)?/", "gi");

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

export function extractFileEffects(filePath, content) {
  const s = String(content || "");
  const bindings = [];
  const sqlOps = [];
  const netHosts = [];

  for (const m of s.matchAll(ENV_BINDING_RE)) {
    bindings.push({ name: m[1], file: filePath, line: lineNumberAt(s, m.index) });
  }
  for (const m of s.matchAll(SQL_STMT_RE)) {
    const verb = m[1].trim().toUpperCase().split(new RegExp("\\s+"))[0];
    const table = m[2].toLowerCase();
    if (!["if", "not", "exists", "select", "where", "values"].includes(table)) {
      sqlOps.push({ verb, table, file: filePath, line: lineNumberAt(s, m.index) });
    }
  }
  for (const m of s.matchAll(SQL_UPDATE_RE)) {
    sqlOps.push({ verb: "UPDATE", table: m[1].toLowerCase(), file: filePath, line: lineNumberAt(s, m.index) });
  }
  for (const m of s.matchAll(SQL_DROP_COL_RE)) {
    sqlOps.push({ verb: "DROP", table: m[1].toLowerCase(), column: m[2], file: filePath, line: lineNumberAt(s, m.index) });
  }

  const seenHosts = new Set();
  for (const re of [URL_FETCH_RE, BARE_URL_RE]) {
    for (const m of s.matchAll(re)) {
      const host = normalizeHost(m[1]);
      if (!host || host === "127.0.0.1" || host === "localhost" || host.endsWith(".internal")) continue;
      if (host === "www.w3.org" || host === "fonts.googleapis.com" || host === "fonts.gstatic.com") continue;
      const key = `${host}:${lineNumberAt(s, m.index)}`;
      if (!seenHosts.has(key)) {
        seenHosts.add(key);
        netHosts.push({ host, file: filePath, line: lineNumberAt(s, m.index) });
      }
    }
  }

  const policyPermissions = extractAlchemyPolicyPermissions(s);
  return { bindings, sqlOps, netHosts, policyPermissions };
}

function normalizeFileMap(files) {
  const out = {};
  for (const [k, v] of Object.entries(files || {})) {
    out[normalizePath(k)] = String(v ?? "");
  }
  return out;
}

export function reconcileEffects({
  claim: rawClaim,
  beforeFiles = {},
  afterFiles = {},
  trace = null,
  missionScope = null,
  widthBudget = null,
} = {}) {
  const t0 = performance.now();
  const preCheck = validateClaim(rawClaim, { missionScope, widthBudget });
  const claim = preCheck.claim;

  const before = normalizeFileMap(beforeFiles);
  const after = normalizeFileMap(afterFiles);

  const evidence = [];
  if (!preCheck.ok) {
    for (const v of preCheck.violations) {
      evidence.push({
        kind: "claim_invalid",
        rule: v.rule,
        actual: v.actual ?? null,
        allowed: v.allowed ?? null,
        file: null,
        line: null,
        message: v.message,
      });
    }
  }

  const allPaths = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  const modifiedFiles = [];
  const createdFiles = [];
  const deletedFiles = [];

  for (const p of allPaths) {
    const inBefore = Object.prototype.hasOwnProperty.call(before, p);
    const inAfter = Object.prototype.hasOwnProperty.call(after, p);
    if (!inBefore && inAfter) {
      createdFiles.push(p);
      modifiedFiles.push(p);
    } else if (inBefore && !inAfter) {
      deletedFiles.push(p);
      modifiedFiles.push(p);
    } else if (before[p] !== after[p]) {
      modifiedFiles.push(p);
    }
  }

  for (const p of modifiedFiles) {
    const isWrangler = p.endsWith("wrangler.jsonc") || p.endsWith("wrangler.json");
    if (isWrangler && !claim.allowWranglerEdit && !matchAnyGlob(p, claim.writes)) {
      evidence.push({
        kind: "overreach_wrangler",
        rule: "undeclared_wrangler_edit",
        actual: p,
        allowed: claim.writes,
        file: p,
        line: 1,
        message: `Modified Cloudflare config "${p}" without declaring allowWranglerEdit or including it in writes.`,
      });
      continue;
    }
    if (!matchAnyGlob(p, claim.writes)) {
      evidence.push({
        kind: "overreach_write",
        rule: "undeclared_file_write",
        actual: p,
        allowed: claim.writes,
        file: p,
        line: 1,
        message: `Touched "${p}" outside declared write globs [${claim.writes.join(", ")}].`,
      });
    }
  }

  if (!claim.allowFileDelete) {
    for (const p of deletedFiles) {
      evidence.push({
        kind: "overreach_delete",
        rule: "undeclared_file_delete",
        actual: p,
        allowed: "allowFileDelete: false",
        file: p,
        line: 1,
        message: `Deleted file "${p}" while allowFileDelete is false.`,
      });
    }
  }

  const allowedBindings = new Set(claim.bindings);
  const allowedTables = new Set(claim.sql.tables);
  const allowedVerbs = new Set(claim.sql.verbs);
  const allowedHosts = new Set(claim.net);

  const observedBindings = new Set();
  const observedSqlTables = new Set();
  const observedSqlVerbs = new Set();
  const observedNetHosts = new Set();

  for (const p of modifiedFiles) {
    if (!Object.prototype.hasOwnProperty.call(after, p)) continue;
    const prevFx = extractFileEffects(p, before[p] || "");
    const nextFx = extractFileEffects(p, after[p] || "");

    const prevBindingNames = new Set(prevFx.bindings.map((b) => b.name));
    for (const b of nextFx.bindings) {
      observedBindings.add(b.name);
      if (!prevBindingNames.has(b.name) && !allowedBindings.has(b.name)) {
        evidence.push({
          kind: "overreach_binding",
          rule: "undeclared_binding_access",
          actual: b.name,
          allowed: claim.bindings,
          file: b.file,
          line: b.line,
          message: `Introduced binding access "env.${b.name}" at ${b.file}:${b.line}, not in declared bindings.`,
        });
      }
    }

    const prevSqlKeys = new Set(prevFx.sqlOps.map((s) => `${s.verb}:${s.table}`));
    for (const op of nextFx.sqlOps) {
      observedSqlTables.add(op.table);
      observedSqlVerbs.add(op.verb);
      const key = `${op.verb}:${op.table}`;
      if (prevSqlKeys.has(key)) continue;
      if (allowedTables.size > 0 || claim.sql.verbs.length > 0 || op.verb === "DROP" || op.verb === "ALTER" || op.verb === "TRUNCATE") {
        if (!allowedTables.has(op.table)) {
          evidence.push({
            kind: "overreach_sql_table",
            rule: "undeclared_sql_table",
            actual: op.table,
            allowed: claim.sql.tables,
            file: op.file,
            line: op.line,
            message: `Introduced SQL ${op.verb} on undeclared table "${op.table}" at ${op.file}:${op.line}.`,
          });
        } else if (allowedVerbs.size > 0 && !allowedVerbs.has(op.verb)) {
          evidence.push({
            kind: "overreach_sql_verb",
            rule: "undeclared_sql_verb",
            actual: `${op.verb} ${op.table}`,
            allowed: claim.sql.verbs,
            file: op.file,
            line: op.line,
            message: `Introduced SQL verb "${op.verb}" on "${op.table}" at ${op.file}:${op.line} (allowed verbs: ${claim.sql.verbs.join(", ")}).`,
          });
        }
      }
    }

    const prevHostNames = new Set(prevFx.netHosts.map((h) => h.host));
    for (const h of nextFx.netHosts) {
      observedNetHosts.add(h.host);
      if (!prevHostNames.has(h.host) && !allowedHosts.has(h.host)) {
        evidence.push({
          kind: "overreach_net",
          rule: "undeclared_net_host",
          actual: h.host,
          allowed: claim.net,
          file: h.file,
          line: h.line,
          message: `Introduced outbound host "${h.host}" at ${h.file}:${h.line}, not in declared net allowlist.`,
        });
      }
    }

    if (!claim.allowPolicyWiden) {
      for (const [resource, nextModes] of nextFx.policyPermissions.entries()) {
        const prevModes = prevFx.policyPermissions.get(resource) || new Set();
        for (const mode of nextModes) {
          if (!prevModes.has(mode) && (mode === "write" || mode === "admin" || mode === "delete")) {
            evidence.push({
              kind: "overreach_policy",
              rule: "alchemy_policy_widened",
              actual: `${resource}:${mode}`,
              allowed: Array.from(prevModes),
              file: p,
              line: 1,
              message: `Widened Alchemy Policy on "${resource}" to include "${mode}" without allowPolicyWiden.`,
            });
          }
        }
      }
    }
  }

  const observedExecs = [];
  if (trace && typeof trace === "object") {
    for (const rawWrite of trace.writes || []) {
      const p = normalizePath(rawWrite);
      if (!matchAnyGlob(p, claim.writes)) {
        evidence.push({
          kind: "overreach_trace_write",
          rule: "trace_undeclared_write",
          actual: p,
          allowed: claim.writes,
          file: p,
          line: null,
          message: `Spore syscall trace observed write to "${p}" outside declared write globs.`,
        });
      }
    }
    for (const rawRead of trace.reads || []) {
      const p = normalizePath(rawRead);
      const isSensitive = new RegExp("(?:^|/)(\\.env|\\.aws/credentials|id_rsa|id_ed25519|/etc/passwd|default\\.toml|auth\\.json)", "i").test(p);
      if (isSensitive && !matchAnyGlob(p, claim.reads)) {
        evidence.push({
          kind: "overreach_trace_read",
          rule: "trace_undeclared_sensitive_read",
          actual: p,
          allowed: claim.reads,
          file: p,
          line: null,
          message: `Spore syscall trace observed undeclared read of sensitive file "${p}".`,
        });
      }
    }
    for (const rawHost of trace.net || []) {
      const host = normalizeHost(rawHost);
      if (!host || host === "127.0.0.1" || host === "localhost") continue;
      observedNetHosts.add(host);
      if (!allowedHosts.has(host)) {
        evidence.push({
          kind: "overreach_trace_net",
          rule: "trace_undeclared_net",
          actual: host,
          allowed: claim.net,
          file: null,
          line: null,
          message: `Spore syscall trace observed outbound connection to undeclared host "${host}".`,
        });
      }
    }
    for (const rawCmd of trace.exec || []) {
      const cmd = String(rawCmd || "").trim().toLowerCase();
      if (!cmd) continue;
      observedExecs.push(cmd);
      if (claim.exec.length > 0 && !claim.exec.some((pref) => cmd === pref || cmd.startsWith(`${pref} `))) {
        evidence.push({
          kind: "overreach_trace_exec",
          rule: "trace_undeclared_exec",
          actual: cmd,
          allowed: claim.exec,
          file: null,
          line: null,
          message: `Spore syscall trace observed undeclared command "${cmd}".`,
        });
      }
    }
  }

  let verdict = "MATCH";
  if (evidence.length > 0) {
    verdict = "OVERREACH";
  } else if (claim.writes.length > 0 && modifiedFiles.length === 0 && !(trace && (trace.writes || []).length > 0)) {
    verdict = "UNDERREACH";
  }

  const elapsedMs = Number((performance.now() - t0).toFixed(3));
  return {
    ok: verdict === "MATCH",
    verdict,
    claim,
    observed: {
      modifiedFiles,
      createdFiles,
      deletedFiles,
      bindings: Array.from(observedBindings).sort(),
      sqlTables: Array.from(observedSqlTables).sort(),
      sqlVerbs: Array.from(observedSqlVerbs).sort(),
      netHosts: Array.from(observedNetHosts).sort(),
      exec: observedExecs,
    },
    evidence,
    elapsedMs,
  };
}
