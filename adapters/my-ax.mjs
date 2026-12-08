export function buildMyAxMissionOutcome({ missionId = "mission", receipt, sourceUrl = null } = {}) {
  const payload = receipt?.payload || {};
  const verdict = payload.verdict || "OVERREACH";
  const evidence = Array.isArray(payload.evidence) ? payload.evidence : [];
  const receiptSha256 = receipt?.receiptSha256 || "";

  if (verdict === "MATCH") {
    return {
      action: "auto_proceed",
      needsOperator: false,
      verdict,
      receiptSha256,
      attention: null,
      deskCard: null,
    };
  }

  const topItems = evidence.slice(0, 6).map((e) => ({
    kind: e.kind,
    actual: e.actual,
    file: e.file,
    line: e.line,
    message: e.message,
  }));

  const firstMsg = topItems[0]?.message || `Contract verdict was ${verdict}.`;
  const cardId = `ec-${String(missionId).replace(new RegExp("[^a-zA-Z0-9_-]", "g"), "").slice(0, 24)}-${receiptSha256.slice(0, 8)}`;

  return {
    action: "escalate_attention",
    needsOperator: true,
    verdict,
    receiptSha256,
    attention: {
      severity: verdict === "OVERREACH" ? "high" : "medium",
      title: `Effect Contract ${verdict}: ${payload.claim?.intent || missionId}`,
      body: `${firstMsg} (${evidence.length} finding${evidence.length === 1 ? "" : "s"}, receipt ${receiptSha256.slice(0, 12)})`,
      href: "/?action=desk",
    },
    deskCard: {
      cardId,
      title: `${verdict}: ${payload.claim?.intent || missionId}`,
      summary: firstMsg,
      sourceUrl,
      receiptSha256,
      verdict,
      offendingItems: topItems,
      decisions: [
        { id: "reject_rollback", label: "Reject & Rollback" },
        { id: "widen_once", label: "Accept Divergence Once" },
      ],
    },
  };
}
