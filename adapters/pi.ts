import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

const REAL_FILE = fs.realpathSync(fileURLToPath(import.meta.url));
const HERE = path.dirname(REAL_FILE);
const CORE_URL = pathToFileURL(path.resolve(HERE, "../src/index.mjs")).href;

type CoreModule = {
  normalizeClaim: (raw: Record<string, unknown>) => {
    intent: string;
    writes: string[];
    bindings: string[];
    sql: { tables: string[]; verbs: string[] };
    net: string[];
    exec: string[];
  };
  matchAnyGlob: (p: string, globs: string[]) => boolean;
  normalizePath: (p: string) => string;
  reconcileEffects: (opts: Record<string, unknown>) => {
    ok: boolean;
    verdict: string;
    evidence: Array<{ kind: string; message: string; file: string | null }>;
    elapsedMs: number;
  };
  createReplayableReceipt: (opts: Record<string, unknown>) => Promise<{
    receiptSha256: string;
    payload: { verdict: string; evidence: Array<{ message: string }> };
  }>;
};

let corePromise: Promise<CoreModule> | null = null;
function loadCore(): Promise<CoreModule> {
  if (!corePromise) {
    corePromise = import(CORE_URL) as Promise<CoreModule>;
  }
  return corePromise;
}

function loadActiveClaim(cwd: string): Record<string, unknown> | null {
  const claimPath = process.env.EFFECT_CONTRACT_FILE || path.join(cwd, ".effect-contract.json");
  if (!fs.existsSync(claimPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(claimPath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export default function effectContractsPiExtension(pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    const rawClaim = loadActiveClaim(ctx.cwd);
    if (!rawClaim) return undefined;
    const core = await loadCore();
    const claim = core.normalizeClaim(rawClaim);

    if (["write", "edit", "hashline"].includes(event.toolName)) {
      const rawPath = String((event.input as { path?: string })?.path || "");
      if (!rawPath) return undefined;
      const rel = core.normalizePath(path.isAbsolute(rawPath) ? path.relative(ctx.cwd, rawPath) : rawPath);
      if (!core.matchAnyGlob(rel, claim.writes)) {
        return {
          block: true,
          reason: `Effect Contract OVERREACH: "${rel}" is outside declared writes [${claim.writes.join(", ")}].`,
        };
      }
    }

    if (event.toolName === "bash" && claim.exec.length > 0) {
      const cmd = String((event.input as { command?: string })?.command || "").trim().toLowerCase();
      if (cmd && !claim.exec.some((pref) => cmd === pref || cmd.startsWith(`${pref} `))) {
        return {
          block: true,
          reason: `Effect Contract OVERREACH: bash "${cmd.slice(0, 80)}" is outside declared exec prefixes [${claim.exec.join(", ")}].`,
        };
      }
    }

    return undefined;
  });

  pi.registerCommand("contract-status", {
    description: "Show the active .effect-contract.json footprint claim in cwd",
    handler: async (_args, ctx) => {
      const raw = loadActiveClaim(ctx.cwd);
      if (!raw) {
        ctx.ui.notify("No .effect-contract.json active in this workspace.", "info");
        return;
      }
      const core = await loadCore();
      const c = core.normalizeClaim(raw);
      ctx.ui.notify(
        `Effect Contract active: "${c.intent}" | writes=[${c.writes.join(", ")}] bindings=[${c.bindings.join(", ")}] sql=[${c.sql.tables.join(", ")}]`,
        "info",
      );
    },
  });

  pi.registerTool({
    name: "effect_contract_check",
    label: "Effect Contract Reconcile",
    description: "Reconcile a before/after file map against a declared Effect Contract claim and produce a content-addressed receipt.",
    parameters: Type.Object({
      claim: Type.Record(Type.String(), Type.Unknown()),
      beforeFiles: Type.Record(Type.String(), Type.String()),
      afterFiles: Type.Record(Type.String(), Type.String()),
    }),
    async execute(_toolCallId, params) {
      const core = await loadCore();
      const receipt = await core.createReplayableReceipt({
        claim: params.claim,
        beforeFiles: params.beforeFiles,
        afterFiles: params.afterFiles,
      });
      return {
        content: [
          {
            type: "text",
            text: `Effect Contract ${receipt.payload.verdict} (sha256=${receipt.receiptSha256.slice(0, 16)}, findings=${receipt.payload.evidence.length})`,
          },
        ],
        details: receipt,
      };
    },
  });
}
