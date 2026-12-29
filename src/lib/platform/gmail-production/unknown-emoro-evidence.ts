import { createHash } from "node:crypto";

export const UNKNOWN_EMORO_OUTBOX_ID = "194f1db9-1402-4542-9061-d72a9362f573";
export const UNKNOWN_EMORO_PROVIDER_MESSAGE_ID = "1a2c16251162ad4a";
export const UNKNOWN_EMORO_SESSION_ID = "e3384257-44da-490e-9d3e-d9afb6d5ce7a";
export const UNKNOWN_EMORO_EVIDENCE_SHA256 = "34077ee216ed45d791a64ee3a399e41a01242c2ad9b457619e644d1b7d5ffde1";

export const UNKNOWN_EMORO_EVIDENCE_RAW = `{
  "kind": "stage2cd-unknown-emoro-duplicate-evidence",
  "outboxId": "194f1db9-1402-4542-9061-d72a9362f573",
  "providerMessageId": "1a2c16251162ad4a",
  "sessionId": "e3384257-44da-490e-9d3e-d9afb6d5ce7a",
  "attemptNo": 1,
  "mailbox": "pat.z@orosvc.com",
  "query": "in:sent after:1798539873 before:1798541674",
  "messageIds": ["1a2c16251162ad4a"],
  "nextPageToken": null,
  "source": "authorized_gmail_connector"
}
`;

export type UnknownEmoroDuplicateEvidence = {
  kind: "stage2cd-unknown-emoro-duplicate-evidence";
  outboxId: string;
  providerMessageId: string;
  sessionId: string;
  attemptNo: number;
  mailbox: string;
  query: string;
  messageIds: string[];
  nextPageToken: null;
  source: string;
};

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function readPinnedUnknownEmoroEvidence(): { ok: true; evidence: UnknownEmoroDuplicateEvidence } | { ok: false; reason: string } {
  if (sha256Hex(UNKNOWN_EMORO_EVIDENCE_RAW) !== UNKNOWN_EMORO_EVIDENCE_SHA256) {
    return { ok: false, reason: "pinned_evidence_sha_mismatch" };
  }
  let parsed: UnknownEmoroDuplicateEvidence;
  try {
    parsed = JSON.parse(UNKNOWN_EMORO_EVIDENCE_RAW) as UnknownEmoroDuplicateEvidence;
  } catch {
    return { ok: false, reason: "pinned_evidence_invalid" };
  }
  if (parsed.kind !== "stage2cd-unknown-emoro-duplicate-evidence") return { ok: false, reason: "pinned_evidence_invalid" };
  if (parsed.outboxId !== UNKNOWN_EMORO_OUTBOX_ID) return { ok: false, reason: "pinned_evidence_invalid" };
  if (parsed.providerMessageId !== UNKNOWN_EMORO_PROVIDER_MESSAGE_ID) return { ok: false, reason: "pinned_evidence_invalid" };
  if (parsed.sessionId !== UNKNOWN_EMORO_SESSION_ID) return { ok: false, reason: "pinned_evidence_invalid" };
  if (parsed.attemptNo !== 1) return { ok: false, reason: "pinned_evidence_invalid" };
  if (parsed.query !== "in:sent after:1798539873 before:1798541674") return { ok: false, reason: "pinned_evidence_invalid" };
  if (!Array.isArray(parsed.messageIds) || parsed.messageIds.length !== 1 || parsed.messageIds[0] !== UNKNOWN_EMORO_PROVIDER_MESSAGE_ID) {
    return { ok: false, reason: "pinned_evidence_invalid" };
  }
  if (parsed.nextPageToken !== null) return { ok: false, reason: "pinned_evidence_invalid" };
  return { ok: true, evidence: parsed };
}

export function pinnedUnknownEmoroDuplicateProof(input: {
  outboxId: string;
  providerMessageId: string;
  sessionId?: string;
  attemptNo: number;
}): boolean {
  const pinned = readPinnedUnknownEmoroEvidence();
  if (!pinned.ok) return false;
  if (input.outboxId !== UNKNOWN_EMORO_OUTBOX_ID) return false;
  if (input.providerMessageId !== UNKNOWN_EMORO_PROVIDER_MESSAGE_ID) return false;
  if (input.attemptNo !== 1) return false;
  if (input.sessionId && input.sessionId !== UNKNOWN_EMORO_SESSION_ID) return false;
  return true;
}
