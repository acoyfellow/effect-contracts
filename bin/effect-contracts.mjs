#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { compileAlchemyDomainContract } from "../src/alchemy-compiler.mjs";
import { createReplayableReceipt, generateSigningKeyPair, replayReceipt } from "../src/receipt.mjs";

const SKIP_DIRS = new Set([".git", "node_modules", ".wrangler", ".cache", "dist"]);

function readDirFiles(rootDir, base = rootDir, out = {}) {
  for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      readDirFiles(path.join(rootDir, ent.name), base, out);
      continue;
    }
    const full = path.join(rootDir, ent.name);
    const rel = path.relative(base, full).replace(new RegExp("\\\\", "g"), "/");
    if (new RegExp("\\.(?:ts|tsx|mts|js|mjs|sql|jsonc?|md)$", "i").test(rel)) {
      out[rel] = fs.readFileSync(full, "utf8");
    }
  }
  return out;
}

function argVal(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : null;
}

const args = process.argv.slice(2);
const cmd = args[0] || "help";

if (cmd === "compile") {
  const domain = argVal(args, "--domain");
  const dir = argVal(args, "--dir") || process.cwd();
  const intent = argVal(args, "--intent") || undefined;
  if (!domain) {
    console.error("Usage: effect-contracts compile --domain <name> [--dir <path>] [--intent <text>]");
    process.exit(1);
  }
  const files = readDirFiles(path.resolve(dir));
  const compiled = compileAlchemyDomainContract({ domain, intent, files });
  console.log(JSON.stringify(compiled, null, 2));
  process.exit(0);
}

if (cmd === "verify") {
  const claimPath = argVal(args, "--claim");
  const beforeDir = argVal(args, "--before");
  const afterDir = argVal(args, "--after");
  const outPath = argVal(args, "--out");
  const sign = args.includes("--sign");
  if (!claimPath || !beforeDir || !afterDir) {
    console.error("Usage: effect-contracts verify --claim <claim.json> --before <dir> --after <dir> [--sign] [--out <receipt.json>]");
    process.exit(1);
  }
  const claim = JSON.parse(fs.readFileSync(path.resolve(claimPath), "utf8"));
  const beforeFiles = readDirFiles(path.resolve(beforeDir));
  const afterFiles = readDirFiles(path.resolve(afterDir));
  const kp = sign ? await generateSigningKeyPair() : null;
  const receipt = await createReplayableReceipt({
    claim,
    beforeFiles,
    afterFiles,
    signingKey: kp?.privateKey || null,
    publicKeyB64: kp?.publicKeyB64 || null,
  });
  if (outPath) {
    fs.writeFileSync(path.resolve(outPath), JSON.stringify(receipt, null, 2) + "\n");
  }
  console.log(JSON.stringify(receipt, null, 2));
  process.exit(receipt.payload.ok ? 0 : 2);
}

if (cmd === "replay") {
  const receiptPath = args[1];
  const beforeDir = argVal(args, "--before");
  const afterDir = argVal(args, "--after");
  if (!receiptPath || !beforeDir || !afterDir) {
    console.error("Usage: effect-contracts replay <receipt.json> --before <dir> --after <dir>");
    process.exit(1);
  }
  const receipt = JSON.parse(fs.readFileSync(path.resolve(receiptPath), "utf8"));
  const beforeFiles = readDirFiles(path.resolve(beforeDir));
  const afterFiles = readDirFiles(path.resolve(afterDir));
  const res = await replayReceipt(receipt, { beforeFiles, afterFiles });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

console.log(
  [
    "effect-contracts: machine-checkable agent footprint claims and replayable receipts",
    "",
    "Commands:",
    "  effect-contracts compile --domain <name> [--dir <path>]",
    "  effect-contracts verify --claim <claim.json> --before <dir> --after <dir> [--sign] [--out <receipt.json>]",
    "  effect-contracts replay <receipt.json> --before <dir> --after <dir>",
  ].join("\n"),
);
