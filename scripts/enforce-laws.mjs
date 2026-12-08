import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REGISTRY = JSON.parse(fs.readFileSync(path.join(REPO, "paths", "registry.json"), "utf8"));

const SKIP_DIRS = new Set([".git", ".cache", ".wrangler", ".guardrail", "node_modules", "receipts"]);
const DISABLE_RE = new RegExp("eslint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error|spock-ignore", "i");
const SKIP_TEST_RE = new RegExp("\\b(?:test|it|describe)\\.(?:skip|only)\\s*\\(|\\bt\\.skip\\s*\\(");
const BYPASS_RE = new RegExp("--no-verify\\b|\\bSKIP_CI\\b");

const violations = [];

for (const g of REGISTRY.protectedGuards || []) {
  if (!fs.existsSync(path.join(REPO, g))) {
    violations.push(`Missing protected guard: ${g}`);
  }
}
for (const p of REGISTRY.paths || []) {
  for (const rel of [p.spec, ...(p.owners || []), ...(p.tests || [])]) {
    if (!fs.existsSync(path.join(REPO, rel))) {
      violations.push(`Path ${p.id} references missing file: ${rel}`);
    }
  }
}

function scan(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      scan(path.join(dir, ent.name));
      continue;
    }
    const full = path.join(dir, ent.name);
    const rel = path.relative(REPO, full).replace(new RegExp("\\\\", "g"), "/");
    if (!new RegExp("\\.(?:mjs|js|ts|jsonc?)$").test(rel)) continue;
    if (rel === "scripts/enforce-laws.mjs") continue;
    const text = fs.readFileSync(full, "utf8");
    if (DISABLE_RE.test(text)) violations.push(`Disable directive found in ${rel}`);
    if (SKIP_TEST_RE.test(text)) violations.push(`Skipped test found in ${rel}`);
    if (BYPASS_RE.test(text)) violations.push(`Guard bypass token found in ${rel}`);
  }
}

scan(REPO);

const wr = fs.readFileSync(path.join(REPO, "wrangler.jsonc"), "utf8");
if (new RegExp('"ai"\\s*:').test(wr)) {
  violations.push("Public Worker wrangler.jsonc must not declare an AI binding.");
}

if (violations.length > 0) {
  console.error("FAIL enforce-laws:\n" + violations.map((v) => `  - ${v}`).join("\n"));
  process.exit(1);
}
console.log("PASS enforce-laws: 0 violations.");
