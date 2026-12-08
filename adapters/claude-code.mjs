import { matchAnyGlob, normalizeClaim, normalizePath } from "../src/claim.mjs";
import { extractFileEffects } from "../src/reconcile.mjs";

export function evaluateClaudeCodeHook(event, rawClaim) {
  const claim = normalizeClaim(rawClaim || {});
  const hookEvent = String(event?.hook_event_name || event?.event || "PreToolUse");
  const toolName = String(event?.tool_name || event?.toolName || "");
  const input = event?.tool_input || event?.input || {};

  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(toolName)) {
    const filePath = normalizePath(input.file_path || input.path || "");
    if (filePath && !matchAnyGlob(filePath, claim.writes)) {
      return {
        decision: "block",
        reason: `Effect Contract OVERREACH (${hookEvent}): "${filePath}" is outside declared writes [${claim.writes.join(", ")}].`,
        verdict: "OVERREACH",
        offending: filePath,
      };
    }

    const nextText = String(input.content || input.new_string || "");
    if (nextText) {
      const fx = extractFileEffects(filePath || "edit", nextText);
      const allowedBindings = new Set(claim.bindings);
      for (const b of fx.bindings) {
        if (!allowedBindings.has(b.name)) {
          return {
            decision: "block",
            reason: `Effect Contract OVERREACH: undeclared binding "env.${b.name}" in ${filePath || "edit"}.`,
            verdict: "OVERREACH",
            offending: b.name,
          };
        }
      }
      const allowedHosts = new Set(claim.net);
      for (const h of fx.netHosts) {
        if (!allowedHosts.has(h.host)) {
          return {
            decision: "block",
            reason: `Effect Contract OVERREACH: undeclared outbound host "${h.host}" in ${filePath || "edit"}.`,
            verdict: "OVERREACH",
            offending: h.host,
          };
        }
      }
    }
  }

  if (toolName === "Bash") {
    const cmd = String(input.command || "").trim().toLowerCase();
    if (cmd && claim.exec.length > 0 && !claim.exec.some((pref) => cmd === pref || cmd.startsWith(`${pref} `))) {
      return {
        decision: "block",
        reason: `Effect Contract OVERREACH: bash command "${cmd.slice(0, 80)}" is outside declared exec prefixes [${claim.exec.join(", ")}].`,
        verdict: "OVERREACH",
        offending: cmd,
      };
    }
  }

  return {
    decision: "approve",
    reason: "Within declared Effect Contract.",
    verdict: "MATCH",
  };
}
