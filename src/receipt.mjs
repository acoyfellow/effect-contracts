import { reconcileEffects } from "./reconcile.mjs";

export const RECEIPT_SCHEMA_VERSION = "receipt.v1";

export function canonicalizeJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeJson(v === undefined ? null : v)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`).join(",")}}`;
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function generateSigningKeyPair() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicKeyB64: bytesToBase64(pubRaw),
  };
}

export async function importPublicKeyB64(publicKeyB64) {
  const raw = base64ToBytes(publicKeyB64);
  return crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, true, ["verify"]);
}

export async function createReplayableReceipt({
  claim,
  beforeFiles = {},
  afterFiles = {},
  trace = null,
  missionScope = null,
  widthBudget = null,
  signingKey = null,
  publicKeyB64 = null,
} = {}) {
  const reconciled = reconcileEffects({
    claim,
    beforeFiles,
    afterFiles,
    trace,
    missionScope,
    widthBudget,
  });

  const inputPayload = {
    claim: reconciled.claim,
    beforeFiles,
    afterFiles,
    trace: trace || null,
    missionScope: missionScope || null,
    widthBudget: widthBudget || null,
  };

  const inputSha256 = await sha256Hex(canonicalizeJson(inputPayload));
  const claimSha256 = await sha256Hex(canonicalizeJson(reconciled.claim));
  const outcomeBody = {
    verdict: reconciled.verdict,
    ok: reconciled.ok,
    observed: reconciled.observed,
    evidence: reconciled.evidence,
  };
  const outcomeSha256 = await sha256Hex(canonicalizeJson(outcomeBody));

  const payload = {
    schema: RECEIPT_SCHEMA_VERSION,
    engine: "@acoyfellow/effect-contracts@0.1.0",
    inputSha256,
    claimSha256,
    outcomeSha256,
    verdict: reconciled.verdict,
    ok: reconciled.ok,
    claim: reconciled.claim,
    observed: reconciled.observed,
    evidence: reconciled.evidence,
  };

  const canonicalPayload = canonicalizeJson(payload);
  const receiptSha256 = await sha256Hex(canonicalPayload);

  let signature = null;
  if (signingKey) {
    const sigBytes = new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, signingKey, new TextEncoder().encode(canonicalPayload)),
    );
    signature = {
      alg: "Ed25519",
      publicKeyB64: publicKeyB64 || null,
      sigB64: bytesToBase64(sigBytes),
    };
  }

  return {
    receiptSha256,
    payload,
    signature,
    elapsedMs: reconciled.elapsedMs,
  };
}

export async function verifyReceiptIntegrity(receipt, publicKeyOverride = null) {
  if (!receipt || !receipt.payload) {
    return { ok: false, reason: "missing_payload" };
  }
  const canonicalPayload = canonicalizeJson(receipt.payload);
  const computedHash = await sha256Hex(canonicalPayload);
  if (computedHash !== receipt.receiptSha256) {
    return { ok: false, reason: "receipt_hash_mismatch", expected: receipt.receiptSha256, actual: computedHash };
  }

  const outcomeBody = {
    verdict: receipt.payload.verdict,
    ok: receipt.payload.ok,
    observed: receipt.payload.observed,
    evidence: receipt.payload.evidence,
  };
  const computedOutcomeHash = await sha256Hex(canonicalizeJson(outcomeBody));
  if (computedOutcomeHash !== receipt.payload.outcomeSha256) {
    return { ok: false, reason: "outcome_hash_mismatch" };
  }

  if (receipt.signature) {
    const pubKey =
      publicKeyOverride ||
      (receipt.signature.publicKeyB64 ? await importPublicKeyB64(receipt.signature.publicKeyB64) : null);
    if (!pubKey) {
      return { ok: false, reason: "missing_public_key" };
    }
    const valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      pubKey,
      base64ToBytes(receipt.signature.sigB64),
      new TextEncoder().encode(canonicalPayload),
    );
    if (!valid) {
      return { ok: false, reason: "invalid_signature" };
    }
  }

  return { ok: true, receiptSha256: computedHash, signatureVerified: Boolean(receipt.signature) };
}

export async function replayReceipt(receipt, { beforeFiles = {}, afterFiles = {}, trace = null, missionScope = null, widthBudget = null, publicKey = null } = {}) {
  const integrity = await verifyReceiptIntegrity(receipt, publicKey);
  if (!integrity.ok) {
    return { ok: false, bitIdentical: false, stage: "integrity", ...integrity };
  }

  const replayed = await createReplayableReceipt({
    claim: receipt.payload.claim,
    beforeFiles,
    afterFiles,
    trace,
    missionScope,
    widthBudget,
  });

  const bitIdentical =
    replayed.receiptSha256 === receipt.receiptSha256 &&
    replayed.payload.inputSha256 === receipt.payload.inputSha256 &&
    replayed.payload.outcomeSha256 === receipt.payload.outcomeSha256;

  return {
    ok: bitIdentical,
    bitIdentical,
    stage: bitIdentical ? "replayed_match" : "replay_divergence",
    expectedSha256: receipt.receiptSha256,
    actualSha256: replayed.receiptSha256,
    signatureVerified: integrity.signatureVerified,
    elapsedMs: replayed.elapsedMs,
  };
}
