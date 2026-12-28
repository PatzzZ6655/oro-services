export const STAGE2_PASSED_PROBES = [
  {
    id: "1a2bb3357f73c450",
    kind: "primary_v1_2",
    expectedRef: "oro-probe-9b2-20261228T055032Z-1c09b9d98e7c4a6d",
    expectedFrom: "pat.z@orosvc.com",
    expectedFromAddress: "pat.z@orosvc.com",
    expectedTo: "zhuyubskl@gmail.com",
    expectedSubject: "[ORO-9B2-HEADER-PROBE] Synthetic Header Retention Check",
    expectedRfcMessageId: "<CAKFJc1YnLd12GDP1ebrKNPWirHAsaiTxX-qpOGePdmM_jp6ibQ@mail.gmail.com>",
    expectedMailbox: "pat.z@orosvc.com",
  },
  {
    id: "1a2bb577c4291bf1",
    kind: "emoro_v1_1",
    expectedRef: "oro-probe-9b2-emoro-20261228T063001Z-1ebffa0874a439de",
    expectedFrom: "Emoro Building <info.emoro@orosvc.com>",
    expectedFromAddress: "info.emoro@orosvc.com",
    expectedTo: "zhuyubskl@gmail.com",
    expectedSubject: "[ORO-9B2-BIZ-PROBE][EMORO] Synthetic Dual-PDF Send-As Check",
    expectedRfcMessageId: "<CAKFJc1aH5N_V946vfJyEueq26W3n_91KHwq=5cJXnDo79_JL_g@mail.gmail.com>",
    expectedMailbox: "pat.z@orosvc.com",
  },
  {
    id: "1a2bb578627b89b2",
    kind: "emporo_v1_1",
    expectedRef: "oro-probe-9b2-emporo-20261228T063004Z-699b747ca536dd4c",
    expectedFrom: "Emporo Plumbing <info.emporo@orosvc.com>",
    expectedFromAddress: "info.emporo@orosvc.com",
    expectedTo: "zhuyubskl@gmail.com",
    expectedSubject: "[ORO-9B2-BIZ-PROBE][EMPORO] Synthetic Dual-PDF Send-As Check",
    expectedRfcMessageId: "<CAKFJc1an2ME6zY0yamweV2KjxxgRMBVnSUtsXrv7tHyMrO+Wqg@mail.gmail.com>",
    expectedMailbox: "pat.z@orosvc.com",
  },
] as const;

export function stage2ProbeById(id: string) {
  return STAGE2_PASSED_PROBES.find((probe) => probe.id === id.trim()) ?? null;
}

function headerValues(
  headers: readonly { name?: string | null; value?: string | null }[],
  name: string,
): string[] {
  return headers
    .filter((header) => (header.name ?? "").trim().toLowerCase() === name.toLowerCase())
    .map((header) => (header.value ?? "").trim());
}

function fromAddress(value: string): string {
  if (!value.includes("<")) return value.trim().toLowerCase();
  return value.slice(value.indexOf("<") + 1, value.indexOf(">")).trim().toLowerCase();
}

function fromMatches(actual: string, expectedHeader: string, expectedAddress: string): boolean {
  return actual === expectedHeader || fromAddress(actual) === expectedAddress;
}

export function verifyStage2ProbeMetadata(input: {
  probeId: string;
  mailbox: string;
  message: {
    id?: string | null;
    labelIds?: readonly string[] | null;
    payload?: { headers?: readonly { name?: string | null; value?: string | null }[] | null } | null;
  };
}): { ok: true; rfcMessageId: string } | { ok: false; reason: string } {
  const probe = stage2ProbeById(input.probeId);
  if (!probe) return { ok: false, reason: "probe_id_rejected" };
  if ((input.message.id ?? "").trim() !== probe.id) return { ok: false, reason: "probe_id_mismatch" };
  if (!(input.message.labelIds ?? []).includes("SENT")) return { ok: false, reason: "probe_sent_label_missing" };
  if (input.mailbox.trim().toLowerCase() !== probe.expectedMailbox) return { ok: false, reason: "mailbox_identity_mismatch" };
  const headers = input.message.payload?.headers ?? [];
  const refs = headerValues(headers, "X-ORO-Outbox-Ref");
  if (refs.length !== 1 || refs[0] !== probe.expectedRef) return { ok: false, reason: "probe_ref_mismatch" };
  const from = headerValues(headers, "From");
  if (from.length !== 1 || !from[0] || !fromMatches(from[0], probe.expectedFrom, probe.expectedFromAddress)) {
    return { ok: false, reason: "probe_alias_mismatch" };
  }
  const to = headerValues(headers, "To");
  if (to.length !== 1 || to[0] !== probe.expectedTo) return { ok: false, reason: "probe_to_mismatch" };
  const subjects = headerValues(headers, "Subject");
  if (subjects.length !== 1 || subjects[0] !== probe.expectedSubject) {
    return { ok: false, reason: "probe_subject_mismatch" };
  }
  const messageIds = headerValues(headers, "Message-ID");
  if (messageIds.length !== 1 || messageIds[0] !== probe.expectedRfcMessageId) {
    return { ok: false, reason: "probe_rfc_message_id_mismatch" };
  }
  return { ok: true, rfcMessageId: messageIds[0]! };
}

export function stage2RfcMessageIdsAreDistinct(ids: readonly string[]): boolean {
  return ids.length === STAGE2_PASSED_PROBES.length && new Set(ids).size === ids.length && ids.every((id) => id.trim() !== "");
}
