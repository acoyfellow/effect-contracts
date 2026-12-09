import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "bin", "effect-contracts.mjs");

const WRANGLER = JSON.stringify({
  name: "acme-app",
  d1_databases: [{ binding: "BILLING_DB", database_name: "billing" }],
  kv_namespaces: [{ binding: "AUTH_SESSIONS", id: "kv-1" }],
});

const BILLING_SRC = `export const BillingPolicy = Policy.make("BillingPolicy", {\n  read: ["BILLING_DB"],\n});\nexport async function getInvoice(env, id) {\n  return env.BILLING_DB.prepare("SELECT id, amount FROM invoices WHERE id = ?").bind(id).first();\n}\n`;
const AUTH_SRC = `export async function checkSession(env, token) {\n  return env.AUTH_SESSIONS.get(token);\n}\n`;

test("CLI init + git-native check + replay + Claude Code hook work end-to-end on a real git repo", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ec-git-"));
  try {
    fs.mkdirSync(path.join(dir, "src", "billing"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src", "auth"), { recursive: true });
    fs.writeFileSync(path.join(dir, "wrangler.jsonc"), WRANGLER);
    fs.writeFileSync(path.join(dir, "src", "billing", "invoices.ts"), BILLING_SRC);
    fs.writeFileSync(path.join(dir, "src", "auth", "middleware.ts"), AUTH_SRC);

    assert.equal(spawnSync("git", ["init", "-b", "main"], { cwd: dir }).status, 0);
    assert.equal(spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir }).status, 0);
    assert.equal(spawnSync("git", ["config", "user.name", "Test"], { cwd: dir }).status, 0);
    assert.equal(spawnSync("git", ["add", "-A"], { cwd: dir }).status, 0);
    assert.equal(spawnSync("git", ["-c", "core.hooksPath=/dev/null", "commit", "-m", "init", "--no-gpg-sign"], { cwd: dir }).status, 0);

    const initRes = spawnSync(process.execPath, [CLI, "init", "--domain", "billing", "--dir", dir], { encoding: "utf8" });
    assert.equal(initRes.status, 0, initRes.stderr);
    assert.ok(fs.existsSync(path.join(dir, ".effect-contract.json")));

    fs.writeFileSync(
      path.join(dir, "src", "billing", "invoices.ts"),
      BILLING_SRC.replace("amount", "amount, currency"),
    );

    const okChk = spawnSync(
      process.execPath,
      [CLI, "check", "--dir", dir, "--base", "HEAD", "--sign", "--out", "receipt.json"],
      { encoding: "utf8" },
    );
    assert.equal(okChk.status, 0, okChk.stdout + okChk.stderr);
    assert.match(okChk.stdout, /^MATCH /);

    const repRes = spawnSync(
      process.execPath,
      [CLI, "replay", path.join(dir, "receipt.json"), "--dir", dir, "--base", "HEAD"],
      { encoding: "utf8" },
    );
    assert.equal(repRes.status, 0, repRes.stdout + repRes.stderr);
    assert.equal(JSON.parse(repRes.stdout).bitIdentical, true);

    fs.writeFileSync(path.join(dir, "src", "auth", "middleware.ts"), "export const bypass = true;\n");
    const badChk = spawnSync(process.execPath, [CLI, "check", "--dir", dir, "--base", "HEAD"], { encoding: "utf8" });
    assert.equal(badChk.status, 2);
    assert.match(badChk.stdout, /^OVERREACH /);
    assert.match(badChk.stdout, /src\/auth\/middleware\.ts/);

    const hookBlock = spawnSync(process.execPath, [CLI, "hook", "--dir", dir], {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: { file_path: "src/auth/middleware.ts", content: "x" },
      }),
      encoding: "utf8",
    });
    assert.equal(hookBlock.status, 2);
    assert.equal(JSON.parse(hookBlock.stdout).decision, "block");

    const hookOk = spawnSync(process.execPath, [CLI, "hook", "--dir", dir], {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: { file_path: "src/billing/invoices.ts", content: "export const ok = 1;" },
      }),
      encoding: "utf8",
    });
    assert.equal(hookOk.status, 0);
    assert.equal(JSON.parse(hookOk.stdout).decision, "approve");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
