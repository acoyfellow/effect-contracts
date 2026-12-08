const BANNED_WILDCARDS = new Set(["*", "**", "**/*", "./**/*", "/", "/*", "src/**", "src/**/*", "**/*.*"]);

const DEFAULT_WIDTH_BUDGET = Object.freeze({
  maxWriteGlobs: 12,
  maxBindings: 8,
  maxSqlTables: 8,
  maxNetHosts: 6,
  maxExecPrefixes: 8,
  allowWildcardAll: false,
});

export function normalizePath(p) {
  return String(p || "")
    .trim()
    .replace(new RegExp("\\\\", "g"), "/")
    .replace(new RegExp("^\\./"), "")
    .replace(new RegExp("/+", "g"), "/");
}

export function globToRegExp(glob) {
  const norm = normalizePath(glob);
  let out = "^";
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i];
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 3;
      } else {
        out += ".*";
        i += 2;
      }
    } else if (ch === "*") {
      out += "[^/]*";
      i += 1;
    } else if (ch === "?") {
      out += "[^/]";
      i += 1;
    } else if ("\\.^$+{}()|[]".includes(ch)) {
      out += "\\" + ch;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  out += "$";
  return new RegExp(out);
}

export function matchAnyGlob(targetPath, globs) {
  const clean = normalizePath(targetPath);
  for (const g of globs || []) {
    if (globToRegExp(g).test(clean)) return true;
  }
  return false;
}

export function normalizeHost(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  try {
    if (s.includes("://")) return new URL(s).hostname.toLowerCase();
  } catch {}
  return s.replace(new RegExp(":\\d+$"), "").replace(new RegExp("/.*$"), "");
}

export function isOverbroadGlob(glob) {
  const g = normalizePath(glob);
  if (!g) return true;
  if (BANNED_WILDCARDS.has(g)) return true;
  if (g === "*/*" || g === "src/*" || g === "packages/**") return true;
  const segments = g.split("/").filter(Boolean);
  if (segments.length <= 1 && g.includes("*")) return true;
  return false;
}

export function normalizeClaim(raw = {}) {
  const sql = raw.sql && typeof raw.sql === "object" ? raw.sql : {};
  const uniq = (arr, fn = (x) => String(x || "").trim()) =>
    Array.from(new Set((Array.isArray(arr) ? arr : []).map(fn).filter(Boolean))).sort();

  return {
    version: "claim.v1",
    intent: String(raw.intent || "").trim(),
    domain: raw.domain ? String(raw.domain).trim() : null,
    reads: uniq(raw.reads, normalizePath),
    writes: uniq(raw.writes, normalizePath),
    bindings: uniq(raw.bindings, (b) => String(b || "").trim()),
    sql: {
      tables: uniq(sql.tables, (t) => String(t || "").trim().toLowerCase()),
      verbs: uniq(sql.verbs, (v) => String(v || "").trim().toUpperCase()),
    },
    net: uniq(raw.net, normalizeHost),
    exec: uniq(raw.exec, (e) => String(e || "").trim().toLowerCase()),
    allowWranglerEdit: Boolean(raw.allowWranglerEdit),
    allowPolicyWiden: Boolean(raw.allowPolicyWiden),
    allowFileDelete: Boolean(raw.allowFileDelete),
  };
}

export function validateClaim(rawClaim, options = {}) {
  const claim = normalizeClaim(rawClaim);
  const budget = { ...DEFAULT_WIDTH_BUDGET, ...(options.widthBudget || {}) };
  const missionScope = options.missionScope ? normalizeClaim(options.missionScope) : null;
  const violations = [];

  if (!claim.intent || claim.intent.length < 3) {
    violations.push({
      rule: "missing_intent",
      message: "Claim must include a non-empty intent describing the task.",
    });
  }

  if (!budget.allowWildcardAll) {
    for (const g of claim.writes) {
      if (isOverbroadGlob(g)) {
        violations.push({
          rule: "overbroad_write_glob",
          actual: g,
          message: `Write glob "${g}" exceeds claim-width discipline (wildcard gaming blocked).`,
        });
      }
    }
    for (const h of claim.net) {
      if (h === "*" || h === "*.*" || h.startsWith("*.")) {
        violations.push({
          rule: "overbroad_net_host",
          actual: h,
          message: `Network host "${h}" uses a wildcard; list explicit hosts only.`,
        });
      }
    }
  }

  if (claim.writes.length > budget.maxWriteGlobs) {
    violations.push({
      rule: "write_budget_exceeded",
      actual: claim.writes.length,
      allowed: budget.maxWriteGlobs,
      message: `Claim declares ${claim.writes.length} write globs (max ${budget.maxWriteGlobs}).`,
    });
  }
  if (claim.bindings.length > budget.maxBindings) {
    violations.push({
      rule: "binding_budget_exceeded",
      actual: claim.bindings.length,
      allowed: budget.maxBindings,
      message: `Claim declares ${claim.bindings.length} bindings (max ${budget.maxBindings}).`,
    });
  }
  if (claim.sql.tables.length > budget.maxSqlTables) {
    violations.push({
      rule: "sql_table_budget_exceeded",
      actual: claim.sql.tables.length,
      allowed: budget.maxSqlTables,
      message: `Claim declares ${claim.sql.tables.length} SQL tables (max ${budget.maxSqlTables}).`,
    });
  }
  if (claim.net.length > budget.maxNetHosts) {
    violations.push({
      rule: "net_budget_exceeded",
      actual: claim.net.length,
      allowed: budget.maxNetHosts,
      message: `Claim declares ${claim.net.length} network hosts (max ${budget.maxNetHosts}).`,
    });
  }
  if (claim.exec.length > budget.maxExecPrefixes) {
    violations.push({
      rule: "exec_budget_exceeded",
      actual: claim.exec.length,
      allowed: budget.maxExecPrefixes,
      message: `Claim declares ${claim.exec.length} exec prefixes (max ${budget.maxExecPrefixes}).`,
    });
  }

  if (missionScope) {
    for (const w of claim.writes) {
      if (!matchAnyGlob(w, missionScope.writes)) {
        violations.push({
          rule: "claim_exceeds_mission_writes",
          actual: w,
          allowed: missionScope.writes,
          message: `Claimed write "${w}" falls outside mission scope.`,
        });
      }
    }
    const allowedBindings = new Set(missionScope.bindings);
    for (const b of claim.bindings) {
      if (!allowedBindings.has(b)) {
        violations.push({
          rule: "claim_exceeds_mission_bindings",
          actual: b,
          allowed: missionScope.bindings,
          message: `Claimed binding "${b}" is not permitted by mission scope.`,
        });
      }
    }
    const allowedTables = new Set(missionScope.sql.tables);
    for (const t of claim.sql.tables) {
      if (!allowedTables.has(t)) {
        violations.push({
          rule: "claim_exceeds_mission_sql_tables",
          actual: t,
          allowed: missionScope.sql.tables,
          message: `Claimed SQL table "${t}" is not permitted by mission scope.`,
        });
      }
    }
    const allowedHosts = new Set(missionScope.net);
    for (const h of claim.net) {
      if (!allowedHosts.has(h)) {
        violations.push({
          rule: "claim_exceeds_mission_net",
          actual: h,
          allowed: missionScope.net,
          message: `Claimed network host "${h}" is not permitted by mission scope.`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    claim,
    violations,
  };
}
