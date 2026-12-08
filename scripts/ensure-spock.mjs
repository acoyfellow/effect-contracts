import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CACHE_DIR = path.join(REPO, ".cache", "spock-local");
const BIN = path.join(CACHE_DIR, "spock");
const SIBLINGS = [
  path.resolve(REPO, "../kiln/.cache/spock-local/spock"),
  path.resolve(REPO, "../sundog/.cache/spock-local/spock"),
];

function works(p) {
  if (!p) return false;
  if (p.includes("/") && !fs.existsSync(p)) return false;
  const r = spawnSync(p, ["--version"], { encoding: "utf8", timeout: 5000 });
  return r.status === 0;
}

if (works(BIN)) {
  console.log(BIN);
  process.exit(0);
}

for (const sib of SIBLINGS) {
  if (works(sib)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.copyFileSync(sib, BIN);
    fs.chmodSync(BIN, 0o755);
    console.log(BIN);
    process.exit(0);
  }
}

if (works("spock")) {
  console.log("spock");
  process.exit(0);
}

function resolveAsset() {
  const p = process.platform;
  const a = process.arch;
  if (p === "darwin" && a === "arm64") return "spock-aarch64-apple-darwin.tar.gz";
  if (p === "darwin" && a === "x64") return "spock-x86_64-apple-darwin.tar.gz";
  if (p === "linux" && a === "arm64") return "spock-aarch64-unknown-linux-musl.tar.gz";
  if (p === "linux" && a === "x64") return "spock-x86_64-unknown-linux-musl.tar.gz";
  throw new Error(`Unsupported platform: ${p}/${a}`);
}

fs.mkdirSync(CACHE_DIR, { recursive: true });
const asset = resolveAsset();
const dlUrl = ["https:", "", "github.com", "leostera", "spock", "releases", "download", "v0.13.0", asset].join("/");
const archive = path.join(CACHE_DIR, asset);
const dl = spawnSync("curl", ["-fsSL", dlUrl, "-o", archive], { encoding: "utf8" });
if (dl.status !== 0) {
  console.error("Failed to download spock binary:", dl.stderr);
  process.exit(1);
}
const ex = spawnSync("tar", ["-xzf", archive, "-C", CACHE_DIR], { encoding: "utf8" });
fs.rmSync(archive, { force: true });
if (ex.status !== 0 || !works(BIN)) {
  console.error("Failed to extract spock binary:", ex.stderr);
  process.exit(1);
}
fs.chmodSync(BIN, 0o755);
console.log(BIN);
