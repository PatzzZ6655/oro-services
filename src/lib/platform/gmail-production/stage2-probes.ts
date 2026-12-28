const RFC_MESSAGE_ID = /^<[^<>\s]+@[^<>\s]+>$/;

export const STAGE2_PASSED_PROBES = [
  {
    id: "1a2bb3357f73c450",
    kind: "primary_v1_2",
    expectedRef: "oro-probe-9b2-20261228T055032Z-1c09b9d98e7c4a6d",
    expectedFrom: "pat.z@orosvc.com",
    expectedTo: "zhuyubskl@gmail.com",
    expectedMailbox: "pat.z@orosvc.com",
  },
  {
    id: "1a2bb577c4291bf1",
    kind: "emoro_v1_1",
    expectedRef: "oro-probe-9b2-emoro-20261228T063001Z-1ebffa0874a439de",
    expectedFrom: "Emoro Building <info.emoro@orosvc.com>",
    expectedTo: "zhuyubskl@gmail.com",
    expectedMailbox: "pat.z@orosvc.com",
  },
  {
    id: "1a2bb578627b89b2",
    kind: "emporo_v1_1",
    expectedRef: "oro-probe-9b2-emporo-20261228T063004Z-699b747ca536dd4c",
    expectedFrom: "Emporo Plumbing <info.emporo@orosvc.com>",
    expectedTo: "zhuyubskl@gmail.com",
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

function fromMatches(actual: string, expected: string): boolean {
  if (actual === expected) return true;
  const expectedAddress = expected.includes("<")
    ? expected.slice(expected.indexOf("<") + 1, expected.indexOf(">")).trim().toLowerCase()
    : expected.trim().toLowerCase();
  const actualAddress = actual.includes("<")
    ? actual.slice(actual.indexOf("<") + 1, actual.indexOf(">")).trim().toLowerCase()
    : actual.trim().toLowerCase();
  return expected === "pat.z@orosvc.com" && actualAddress === expectedAddress;
}

/** Accepted Stage 2 probe subjects are non-empty, single-line, and carry the ORO probe convention. */
export function stage2SubjectMatchesConvention(subject: string): boolean {
  const value = subject.trim();
  return value.length > 0 && !/[\r\n]/.test(subject) && /ORO|9B-2|probe/i.test(value);
}

export function verifyStage2ProbeMetadata(input: {
  probeId: string;
  mailbox: string;
  message: {
    id?: string | null;
    labelIds?: readonly string[] | null;
    payload?: { headers?: readonly { name?: string | null; value?: string | null }[] | null } | null;
  };
}): { ok: true } | { ok: false; reason: string } {
  const probe = stage2ProbeById(input.probeId);
  if (!probe) return { ok: false, reason: "probe_id_rejected" };
  if ((input.message.id ?? "").trim() !== probe.id) return { ok: false, reason: "probe_id_mismatch" };
  if (!(input.message.labelIds ?? []).includes("SENT")) return { ok: false, reason: "probe_sent_label_missing" };
  if (input.mailbox.trim().toLowerCase() !== probe.expectedMailbox) return { ok: false, reason: "mailbox_identity_mismatch" };
  const headers = input.message.payload?.headers ?? [];
  const refs = headerValues(headers, "X-ORO-Outbox-Ref");
  if (refs.length !== 1 || refs[0] !== probe.expectedRef) return { ok: false, reason: "probe_ref_mismatch" };
  const from = headerValues(headers, "From");
  if (from.length !== 1 || !from[0] || !fromMatches(from[0], probe.expectedFrom)) {
    return { ok: false, reason: "probe_alias_mismatch" };
  }
  const to = headerValues(headers, "To");
  if (to.length !== 1 || to[0] !== probe.expectedTo) return { ok: false, reason: "probe_to_mismatch" };
  const subjects = headerValues(headers, "Subject");
  if (subjects.length !== 1 || !stage2SubjectMatchesConvention(subjects[0] ?? "")) {
    return { ok: false, reason: "probe_subject_missing" };
  }
  const messageIds = headerValues(headers, "Message-ID");
  if (messageIds.length !== 1 || !RFC_MESSAGE_ID.test(messageIds[0] ?? "")) {
    return { ok: false, reason: "probe_rfc_message_id_invalid" };
  }
  return { ok: true };
}
