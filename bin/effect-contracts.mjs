#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { evaluateClaudeCodeHook } from "../adapters/claude-code.mjs";
import { compileAlchemyDomainContract } from "../src/alchemy-compiler.mjs";
import { normalizeClaim } from "../src/claim.mjs";
import { createReplayableReceipt, generateSigningKeyPair, replayReceipt } from "../src/receipt.mjs";

const SKIP_DIRS = new Set([".git", "node_modules", ".wrangler", ".cache", ".scout", "dist"]);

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

function argVals(args, flag) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) out.push(args[i + 1]);
  }
  return out;
}

function runGit(cwd, gitArgs) {
  return spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
}

function collectGitDiffFiles(cwd, baseRef, headRef, ignorePaths = []) {
  const ignoreSet = new Set([".effect-contract.json", ...ignorePaths.map((p) => path.relative(cwd, path.resolve(cwd, p)).replace(new RegExp("\\\\", "g"), "/"))]);
  const beforeFiles = {};
  const afterFiles = {};

  const diffArgs = headRef ? ["diff", "--name-status", `${baseRef}...${headRef}`] : ["diff", "--name-status", baseRef];
  const diffRes = runGit(cwd, diffArgs);
  if (diffRes.status !== 0) {
    throw new Error(`git ${diffArgs.join(" ")} failed: ${diffRes.stderr.trim()}`);
  }

  const changed = new Set();
  for (const rawLine of diffRes.stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    const status = parts[0];
    if (status.startsWith("R") && parts.length >= 3) {
      changed.add(parts[1]);
      changed.add(parts[2]);
    } else if (parts[1]) {
      changed.add(parts[1]);
    }
  }

  if (!headRef) {
    const untracked = runGit(cwd, ["ls-files", "--others", "--exclude-standard"]);
    if (untracked.status === 0) {
      for (const line of untracked.stdout.split("\n")) {
        const rel = line.trim();
        if (rel && !ignoreSet.has(rel) && !rel.startsWith(".cache/")) {
          changed.add(rel);
        }
      }
    }
  }

  for (const rel of Array.from(changed).sort()) {
    if (ignoreSet.has(rel)) continue;
    const prev = runGit(cwd, ["show", `${baseRef}:${rel}`]);
    if (prev.status === 0) {
      beforeFiles[rel] = prev.stdout;
    }
    if (headRef) {
      const next = runGit(cwd, ["show", `${headRef}:${rel}`]);
      if (next.status === 0) afterFiles[rel] = next.stdout;
    } else {
      const full = path.join(cwd, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        afterFiles[rel] = fs.readFileSync(full, "utf8");
      }
    }
  }

  return { beforeFiles, afterFiles };
}

const args = process.argv.slice(2);
const cmd = args[0] || "help";

if (cmd === "init") {
  const dir = path.resolve(argVal(args, "--dir") || process.cwd());
  const domain = argVal(args, "--domain");
  const outPath = path.resolve(dir, argVal(args, "--out") || ".effect-contract.json");
  const intent = argVal(args, "--intent");

  let claim;
  if (domain) {
    const files = readDirFiles(dir);
    claim = compileAlchemyDomainContract({ domain, intent: intent || undefined, files }).claim;
  } else {
    const writes = argVals(args, "--write");
    const bindings = argVals(args, "--binding");
    const tables = argVals(args, "--table");
    const verbs = argVals(args, "--verb");
    const net = argVals(args, "--net");
    const exec = argVals(args, "--exec");
    if (writes.length === 0) {
      console.error("Usage: effect-contracts init --domain <name> OR --write <glob> [--binding <NAME>] [--table <tbl>] [--out .effect-contract.json]");
      process.exit(1);
    }
    claim = normalizeClaim({
      intent: intent || `Edit files matching ${writes.join(", ")}`,
      writes,
      bindings,
      sql: { tables, verbs },
      net,
      exec,
    });
  }

  fs.writeFileSync(outPath, JSON.stringify(claim, null, 2) + "\n");
  console.log(`Wrote ${path.relative(process.cwd(), outPath) || outPath}`);
  process.exit(0);
}

if (cmd === "check") {
  const dir = path.resolve(argVal(args, "--dir") || process.cwd());
  const claimPath = path.resolve(dir, argVal(args, "--claim") || ".effect-contract.json");
  const baseRef = argVal(args, "--base") || "HEAD";
  const headRef = argVal(args, "--head") || null;
  const outPath = argVal(args, "--out");
  const sign = args.includes("--sign");
  const asJson = args.includes("--json");

  if (!fs.existsSync(claimPath)) {
    console.error(`Missing contract file: ${claimPath}. Run "effect-contracts init" first.`);
    process.exit(1);
  }

  const rawClaim = JSON.parse(fs.readFileSync(claimPath, "utf8"));
  const claim = rawClaim.claim || rawClaim;
  const { beforeFiles, afterFiles } = collectGitDiffFiles(dir, baseRef, headRef, outPath ? [claimPath, outPath] : [claimPath]);
  const kp = sign ? await generateSigningKeyPair() : null;
  const receipt = await createReplayableReceipt({
    claim,
    beforeFiles,
    afterFiles,
    signingKey: kp?.privateKey || null,
    publicKeyB64: kp?.publicKeyB64 || null,
  });

  if (outPath) {
    fs.writeFileSync(path.resolve(dir, outPath), JSON.stringify(receipt, null, 2) + "\n");
  }

  if (asJson) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    const v = receipt.payload.verdict;
    const n = receipt.payload.evidence.length;
    console.log(`${v} (${n} finding${n === 1 ? "" : "s"}, ${receipt.elapsedMs} ms, sha256=${receipt.receiptSha256.slice(0, 16)})`);
    for (const ev of receipt.payload.evidence) {
      const loc = ev.file ? `${ev.file}${ev.line ? `:${ev.line}` : ""}` : "claim";
      console.log(`  - [${ev.kind}] ${loc}: ${ev.message}`);
    }
    if (outPath) {
      console.log(`  receipt saved: ${outPath}`);
    }
  }
  process.exit(receipt.payload.ok ? 0 : 2);
}

if (cmd === "hook") {
  const dir = path.resolve(argVal(args, "--dir") || process.cwd());
  const claimPath = path.resolve(dir, argVal(args, "--claim") || process.env.EFFECT_CONTRACT_FILE || ".effect-contract.json");
  const stdinText = fs.readFileSync(0, "utf8").trim();
  if (!fs.existsSync(claimPath)) {
    console.log(JSON.stringify({ decision: "approve", reason: "No .effect-contract.json active." }));
    process.exit(0);
  }
  const rawClaim = JSON.parse(fs.readFileSync(claimPath, "utf8"));
  const claim = rawClaim.claim || rawClaim;
  const event = stdinText ? JSON.parse(stdinText) : {};
  const result = evaluateClaudeCodeHook(event, claim);
  console.log(JSON.stringify(result));
  process.exit(result.decision === "block" ? 2 : 0);
}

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
  const rawClaim = JSON.parse(fs.readFileSync(path.resolve(claimPath), "utf8"));
  const claim = rawClaim.claim || rawClaim;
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
  const baseRef = argVal(args, "--base");
  const headRef = argVal(args, "--head") || null;
  const dir = path.resolve(argVal(args, "--dir") || process.cwd());
  if (!receiptPath || (!baseRef && (!beforeDir || !afterDir))) {
    console.error("Usage: effect-contracts replay <receipt.json> (--base HEAD | --before <dir> --after <dir>)");
    process.exit(1);
  }
  const receipt = JSON.parse(fs.readFileSync(path.resolve(receiptPath), "utf8"));
  const { beforeFiles, afterFiles } = baseRef
    ? collectGitDiffFiles(dir, baseRef, headRef, [receiptPath])
    : { beforeFiles: readDirFiles(path.resolve(beforeDir)), afterFiles: readDirFiles(path.resolve(afterDir)) };
  const res = await replayReceipt(receipt, { beforeFiles, afterFiles });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

console.log(
  [
    "effect-contracts: check real agent diffs against declared boundaries",
    "",
    "Commands:",
    "  effect-contracts init --domain <name> | --write <glob> [--out .effect-contract.json]",
    "  effect-contracts check [--base HEAD] [--head <ref>] [--claim .effect-contract.json] [--sign] [--out receipt.json]",
    "  effect-contracts hook [--claim .effect-contract.json]   (reads Claude Code PreToolUse JSON on stdin)",
    "  effect-contracts replay <receipt.json> --base HEAD",
    "  effect-contracts compile --domain <name> [--dir <path>]",
    "  effect-contracts verify --claim <claim.json> --before <dir> --after <dir> [--sign]",
  ].join("\n"),
);
