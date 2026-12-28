export const STAGE2_PASSED_PROBES = [
  {
    id: "1a2bb3357f73c450",
    kind: "primary_v1_2",
    expectedRef: "oro-probe-9b2-20261228T055032Z-1c09b9d98e7c4a6d",
    expectedFromIncludes: "pat.z@orosvc.com",
    expectedMailbox: "pat.z@orosvc.com",
  },
  {
    id: "1a2bb577c4291bf1",
    kind: "emoro_v1_1",
    expectedRef: "",
    expectedFrom: "Emoro Building <info.emoro@orosvc.com>",
    expectedMailbox: "pat.z@orosvc.com",
  },
  {
    id: "1a2bb578627b89b2",
    kind: "emporo_v1_1",
    expectedRef: "",
    expectedFrom: "Emporo Plumbing <info.emporo@orosvc.com>",
    expectedMailbox: "pat.z@orosvc.com",
  },
] as const;

export function stage2ProbeById(id: string) {
  return STAGE2_PASSED_PROBES.find((probe) => probe.id === id.trim()) ?? null;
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
  const values = (name: string) => headers
    .filter((header) => (header.name ?? "").trim().toLowerCase() === name.toLowerCase())
    .map((header) => (header.value ?? "").trim());
  const refs = values("X-ORO-Outbox-Ref");
  if (refs.length !== 1 || !refs[0]) return { ok: false, reason: "probe_ref_uniqueness_failed" };
  if (probe.expectedRef && refs[0] !== probe.expectedRef) return { ok: false, reason: "probe_ref_mismatch" };
  const from = values("From");
  if (from.length !== 1 || !from[0]) return { ok: false, reason: "probe_from_missing" };
  if ("expectedFrom" in probe && probe.expectedFrom && from[0] !== probe.expectedFrom) {
    return { ok: false, reason: "probe_alias_mismatch" };
  }
  if ("expectedFromIncludes" in probe && probe.expectedFromIncludes && !from[0].toLowerCase().includes(probe.expectedFromIncludes)) {
    return { ok: false, reason: "probe_from_mismatch" };
  }
  const to = values("To");
  if (to.length !== 1 || !to[0]) return { ok: false, reason: "probe_to_missing" };
  return { ok: true };
}
