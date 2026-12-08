import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REGISTRY = JSON.parse(fs.readFileSync(path.join(REPO, "paths", "registry.json"), "utf8"));
const LOCK_PATH = path.join(REPO, "specs", "drift-lock.json");
const UPDATE = process.argv.includes("--update");

function sha(rel) {
  return crypto.createHash("sha256").update(fs.readFileSync(path.join(REPO, rel))).digest("hex");
}

const spockRes = spawnSync(process.execPath, [path.join(HERE, "ensure-spock.mjs")], { encoding: "utf8" });
if (spockRes.status !== 0) {
  console.error(spockRes.stderr);
  process.exit(1);
}
const spockBin = spockRes.stdout.trim();
const specFiles = fs
  .readdirSync(path.join(REPO, "specs"))
  .filter((f) => f.endsWith(".spock"))
  .sort()
  .map((f) => path.join(REPO, "specs", f));
for (const sf of specFiles) {
  const okChk = spawnSync(spockBin, ["check", "--model", "ok", sf], { encoding: "utf8" });
  process.stdout.write(okChk.stdout || "");
  process.stderr.write(okChk.stderr || "");
  if (okChk.status !== 0) {
    process.exit(okChk.status || 1);
  }
  const brokenChk = spawnSync(spockBin, ["check", "--model", "broken", sf], { encoding: "utf8" });
  if (brokenChk.status === 0) {
    console.error(`FAIL spock mutant: broken model in ${path.basename(sf)} unexpectedly passed!`);
    process.exit(1);
  }
  console.log(`PASS spock mutant: ${path.basename(sf)} broken model caught as expected.`);
}

const computed = {};
for (const p of REGISTRY.paths) {
  const files = {};
  for (const rel of [p.spec, ...p.owners, ...p.tests]) {
    files[rel] = sha(rel);
  }
  computed[p.id] = { spec: p.spec, files };
}

if (UPDATE) {
  fs.writeFileSync(LOCK_PATH, JSON.stringify({ version: "1.0.0", paths: computed }, null, 2) + "\n");
  console.log(`Updated specs/drift-lock.json for ${Object.keys(computed).length} golden paths.`);
  process.exit(0);
}

if (!fs.existsSync(LOCK_PATH)) {
  console.error("Missing specs/drift-lock.json. Run: node scripts/verify-drift-lock.mjs --update");
  process.exit(1);
}

const locked = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
const diffs = [];
for (const [id, entry] of Object.entries(computed)) {
  const prev = locked.paths?.[id]?.files || {};
  for (const [rel, h] of Object.entries(entry.files)) {
    if (prev[rel] !== h) {
      diffs.push(`${id}: ${rel} changed (${String(prev[rel] || "missing").slice(0, 12)} -> ${h.slice(0, 12)})`);
    }
  }
}

if (diffs.length > 0) {
  console.error("FAIL drift-lock:\n" + diffs.map((d) => `  - ${d}`).join("\n"));
  process.exit(1);
}
console.log(`PASS drift-lock: ${Object.keys(computed).length} golden paths verified.`);
