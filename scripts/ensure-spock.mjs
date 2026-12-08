import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const BIN = path.join(REPO, ".cache", "spock-local", "spock");
const SIBLINGS = [
  "/Users/jcoeyman/cloudflare/kiln/.cache/spock-local/spock",
  "/Users/jcoeyman/cloudflare/sundog/.cache/spock-local/spock",
];

function works(p) {
  if (!p || !fs.existsSync(p)) return false;
  const r = spawnSync(p, ["--version"], { encoding: "utf8" });
  return r.status === 0;
}

if (works(BIN)) {
  console.log(BIN);
  process.exit(0);
}

for (const sib of SIBLINGS) {
  if (works(sib)) {
    fs.mkdirSync(path.dirname(BIN), { recursive: true });
    fs.copyFileSync(sib, BIN);
    fs.chmodSync(BIN, 0o755);
    console.log(BIN);
    process.exit(0);
  }
}

const onPath = spawnSync("which", ["spock"], { encoding: "utf8" });
if (onPath.status === 0 && works(onPath.stdout.trim())) {
  console.log(onPath.stdout.trim());
  process.exit(0);
}

const url = "https://github.com/leostera/spock/releases/download/v0.13.0/spock-x86_64-unknown-linux-gnu.tar.gz";
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
const osName = process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu";
const dlUrl = `https://github.com/leostera/spock/releases/download/v0.13.0/spock-${arch}-${osName}.tar.gz`;
fs.mkdirSync(path.dirname(BIN), { recursive: true });
const dl = spawnSync("sh", ["-c", `curl -fsSL "${dlUrl || url}" | tar -xz -C "${path.dirname(BIN)}"`], {
  encoding: "utf8",
});
if (dl.status !== 0 || !works(BIN)) {
  console.error("Failed to install spock binary:", dl.stderr);
  process.exit(1);
}
console.log(BIN);
