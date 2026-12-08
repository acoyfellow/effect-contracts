import { normalizeClaim, normalizeHost, normalizePath } from "./claim.mjs";

const ENV_BINDING_RE = new RegExp("\\b(?:env|this\\.env)\\.([A-Z][A-Z0-9_]{1,40})\\b", "g");
const SQL_TABLE_RE = new RegExp("\\b(?:FROM|INTO|UPDATE|CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|ALTER\\s+TABLE|DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?)\\s+[`\"']?([a-zA-Z_][a-zA-Z0-9_]*)[`\"']?", "gi");
const SQL_VERB_RE = new RegExp("\\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\\b", "gi");
const URL_HOST_RE = new RegExp("https?://([a-z0-9.-]+)(?::\\d+)?", "gi");
const ALCHEMY_POLICY_RE = new RegExp("\\b(?:Policy|Story|Aggregate|View|Saga)\\.(?:make|define|create|of)?\\s*\\(\\s*['\"]([^'\"]+)['\"]", "g");
const ALCHEMY_CLASS_RE = new RegExp("class\\s+([A-Z]\\w+)\\s+extends\\s+(?:Policy|Story|Aggregate|View|Saga)\\b", "g");
const BINDING_ACCESS_RE = new RegExp("\\b(?:read|write|admin|delete)\\s*:\\s*\\[([^\\]]+)\\]", "gi");

function stripJsonc(raw) {
  let out = "";
  let inStr = false;
  let quote = "";
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === quote) {
        inStr = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out.replace(new RegExp(",\\s*([}\\]])", "g"), "$1");
}

function parseWranglerBindings(files) {
  const bindings = new Set();
  for (const [filePath, content] of Object.entries(files || {})) {
    const norm = normalizePath(filePath);
    if (!norm.endsWith("wrangler.jsonc") && !norm.endsWith("wrangler.json")) continue;
    try {
      const cfg = JSON.parse(stripJsonc(String(content || "")));
      for (const arrKey of ["d1_databases", "kv_namespaces", "r2_buckets", "workflows", "hyperdrive", "vectorize", "services", "analytics_engine_datasets"]) {
        for (const item of cfg[arrKey] || []) {
          if (item?.binding) bindings.add(String(item.binding));
        }
      }
      for (const dob of cfg.durable_objects?.bindings || []) {
        if (dob?.name) bindings.add(String(dob.name));
      }
      for (const p of cfg.queues?.producers || []) {
        if (p?.binding) bindings.add(String(p.binding));
      }
      if (cfg.ai?.binding) bindings.add(String(cfg.ai.binding));
      if (cfg.assets?.binding) bindings.add(String(cfg.assets.binding));
    } catch {}
  }
  return bindings;
}

export function extractAlchemyPolicyPermissions(content) {
  const perms = new Map();
  const s = String(content || "");
  for (const m of s.matchAll(BINDING_ACCESS_RE)) {
    const mode = m[0].split(":")[0].trim().toLowerCase();
    const names = [...m[1].matchAll(new RegExp("['\"]([A-Za-z0-9_.-]+)['\"]", "g"))].map((x) => x[1]);
    for (const name of names) {
      if (!perms.has(name)) perms.set(name, new Set());
      perms.get(name).add(mode);
    }
  }
  return perms;
}

export function compileAlchemyDomainContract({
  domain,
  intent,
  files = {},
  extraExec = ["npm test", "node --test"],
  allowWranglerEdit = false,
} = {}) {
  const target = String(domain || "").trim().toLowerCase();
  if (!target) {
    throw new Error("compileAlchemyDomainContract requires a non-empty domain or story name");
  }

  const wranglerBindings = parseWranglerBindings(files);
  const ownedFiles = [];
  const readFiles = [];
  const discoveredSymbols = [];
  const bindings = new Set();
  const sqlTables = new Set();
  const sqlVerbs = new Set();
  const netHosts = new Set();
  const policyPermissions = {};

  const entries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));

  for (const [rawPath, rawContent] of entries) {
    const filePath = normalizePath(rawPath);
    const content = String(rawContent || "");
    const lowPath = filePath.toLowerCase();

    const pathMatches =
      lowPath.includes(`/${target}/`) ||
      lowPath.startsWith(`${target}/`) ||
      lowPath.includes(`/${target}.`) ||
      lowPath.startsWith(`${target}.`) ||
      lowPath.includes(`${target}_`) ||
      lowPath.includes(`${target}-`);

    const symbolsInFile = [
      ...[...content.matchAll(ALCHEMY_POLICY_RE)].map((m) => m[1]),
      ...[...content.matchAll(ALCHEMY_CLASS_RE)].map((m) => m[1]),
    ];
    const symbolMatches = symbolsInFile.some((sym) => sym.toLowerCase().includes(target));

    if (lowPath.endsWith("wrangler.jsonc") || lowPath.endsWith("wrangler.json")) {
      readFiles.push(filePath);
      continue;
    }

    if (pathMatches || symbolMatches) {
      ownedFiles.push(filePath);
      for (const sym of symbolsInFile) discoveredSymbols.push(sym);

      for (const m of content.matchAll(ENV_BINDING_RE)) {
        const b = m[1];
        if (wranglerBindings.size === 0 || wranglerBindings.has(b)) {
          bindings.add(b);
        }
      }
      for (const m of content.matchAll(SQL_TABLE_RE)) {
        const tbl = m[1].toLowerCase();
        if (!["if", "not", "exists", "select", "where", "values"].includes(tbl)) {
          sqlTables.add(tbl);
        }
      }
      for (const m of content.matchAll(SQL_VERB_RE)) {
        const v = m[1].toUpperCase();
        if (["SELECT", "INSERT", "UPDATE", "DELETE"].includes(v)) {
          sqlVerbs.add(v);
        }
      }
      for (const m of content.matchAll(URL_HOST_RE)) {
        const host = normalizeHost(m[1]);
        if (host && host !== "127.0.0.1" && host !== "localhost" && !host.endsWith(".internal")) {
          netHosts.add(host);
        }
      }

      const perms = extractAlchemyPolicyPermissions(content);
      for (const [resource, modes] of perms.entries()) {
        if (!policyPermissions[resource]) policyPermissions[resource] = [];
        for (const mode of modes) {
          if (!policyPermissions[resource].includes(mode)) {
            policyPermissions[resource].push(mode);
          }
        }
        policyPermissions[resource].sort();
      }
    }
  }

  const writes = ownedFiles.length > 0 ? ownedFiles : [`src/${target}/**/*`];
  const reads = Array.from(new Set([...readFiles, ...writes])).sort();

  const claim = normalizeClaim({
    intent: intent || `Modify Alchemy domain "${target}" within its declared Story and Policy footprint`,
    domain: target,
    reads,
    writes,
    bindings: Array.from(bindings),
    sql: {
      tables: Array.from(sqlTables),
      verbs: sqlVerbs.size > 0 ? Array.from(sqlVerbs) : ["SELECT"],
    },
    net: Array.from(netHosts),
    exec: extraExec,
    allowWranglerEdit,
    allowPolicyWiden: false,
    allowFileDelete: false,
  });

  return {
    domain: target,
    claim,
    discovered: {
      ownedFiles,
      symbols: Array.from(new Set(discoveredSymbols)).sort(),
      wranglerBindings: Array.from(wranglerBindings).sort(),
      policyPermissions,
    },
  };
}
