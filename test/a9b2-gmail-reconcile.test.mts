import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  GMAIL_METADATA_SCOPE,
  GMAIL_READONLY_SCOPE,
  GMAIL_RECONCILE_METADATA_HEADERS,
  buildGmailSentListRequest,
  gmailMetadataScopeSupportsQuery,
  invoiceA9BGmailUnknownReconcileEnabled,
  reconcileGmailSentByOutboxRef,
  type GmailMetadataMessage,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";

const CLAIMED_AT = "2026-12-27T02:00:00.000Z";
const MAILBOX = "pat.z@orosvc.com";
const FROM = "Emoro Building <info.emoro@orosvc.com>";
const TO = "zhuyubskl@gmail.com";
const SUBJECT = "[A9-TEST] Tax Invoice TEST_INV_GMAIL";
const REF = "oro-outbox:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function headers(patch: Record<string, string | string[]> = {}) {
  const values: Record<string, string | string[]> = {
    From: FROM,
    To: TO,
    Subject: SUBJECT,
    "Message-ID": "<rewritten@mail.gmail.com>",
    [EMAIL_OUTBOX_REF_HEADER]: REF,
    ...patch,
  };
  return Object.entries(values).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((item) => ({ name, value: item })),
  );
}

function message(id: string, patch: Partial<GmailMetadataMessage> & { headerPatch?: Record<string, string | string[]> } = {}): GmailMetadataMessage {
  return {
    id,
    labelIds: patch.labelIds ?? ["SENT"],
    internalDate: Object.prototype.hasOwnProperty.call(patch, "internalDate") ? patch.internalDate : String(Date.parse(CLAIMED_AT)),
    payload: { headers: headers(patch.headerPatch) },
  };
}

function mockClient(input: {
  messages: GmailMetadataMessage[];
  pages?: GmailMetadataMessage[][];
  profile?: string;
  listError?: Error;
  getError?: Error;
  profileError?: Error;
}): GmailReconcileClient & { listRequests: unknown[]; getRequests: unknown[] } {
  const pages = input.pages ?? [input.messages];
  const byId = new Map(pages.flat().map((row) => [String(row.id), row]));
  const client = {
    listRequests: [] as unknown[],
    getRequests: [] as unknown[],
    async getProfile() {
      if (input.profileError) throw input.profileError;
      return { emailAddress: input.profile ?? MAILBOX };
    },
    async listMessages(request: { pageToken?: string; q?: string; labelIds?: readonly string[] }) {
      client.listRequests.push(request);
      if (input.listError) throw input.listError;
      const index = request.pageToken ? Number(request.pageToken) : 0;
      const page = pages[index] ?? [];
      const next = index + 1 < pages.length ? String(index + 1) : undefined;
      return { messages: page.map((row) => ({ id: row.id })), nextPageToken: next };
    },
    async getMessage(request: { id: string; format: string; metadataHeaders: readonly string[] }) {
      client.getRequests.push(request);
      if (input.getError) throw input.getError;
      const found = byId.get(request.id);
      if (!found) throw new Error("missing gmail message");
      return found;
    },
  };
  return client;
}

const target = {
  reconciliationRef: REF,
  from: FROM,
  to: TO,
  subject: SUBJECT,
  claimedAt: CLAIMED_AT,
  mailbox: MAILBOX,
};

test("gmail.metadata never supports q and bounded mode lists SENT without a query", () => {
  assert.equal(gmailMetadataScopeSupportsQuery(), false);
  const emptyScope = buildGmailSentListRequest({
    mode: "gmail_metadata_bounded",
    scope: "",
    claimedAt: CLAIMED_AT,
  });
  assert.equal(emptyScope.ok, false);
  const built = buildGmailSentListRequest({
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    claimedAt: CLAIMED_AT,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.request.labelIds, ["SENT"]);
  assert.equal("q" in built.request, false);
  const source = readFileSync(new URL("../src/lib/platform/outbox/gmail-reconcile.ts", import.meta.url), "utf8");
  assert.match(source, /gmail\.metadata/);
  assert.doesNotMatch(source, /gmail\.metadata.*supports the `q`/);
});

test("gmail_readonly_query uses q plus SENT only with gmail.readonly and UNIX-second bounds", () => {
  const denied = buildGmailSentListRequest({
    mode: "gmail_readonly_query",
    scope: GMAIL_METADATA_SCOPE,
    claimedAt: CLAIMED_AT,
  });
  assert.equal(denied.ok, false);
  const built = buildGmailSentListRequest({
    mode: "gmail_readonly_query",
    scope: GMAIL_READONLY_SCOPE,
    claimedAt: CLAIMED_AT,
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.request.labelIds, ["SENT"]);
  assert.match(built.request.q ?? "", /in:sent after:\d+ before:\d+/);
});

test("automated Gmail unknown reconciliation stays manual-only unless both gates are exactly true", () => {
  assert.equal(invoiceA9BGmailUnknownReconcileEnabled({}), false);
  assert.equal(invoiceA9BGmailUnknownReconcileEnabled({
    INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_ENABLED: "true",
  }), false);
  assert.equal(invoiceA9BGmailUnknownReconcileEnabled({
    INVOICE_A9B_GMAIL_HEADER_PROBE_PASSED: "true",
  }), false);
  assert.equal(invoiceA9BGmailUnknownReconcileEnabled({
    INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_ENABLED: "true",
    INVOICE_A9B_GMAIL_HEADER_PROBE_PASSED: "true",
  }), true);
});

test("exact unique X-ORO-Outbox-Ref match succeeds on both query modes", async () => {
  for (const mode of ["gmail_metadata_bounded", "gmail_readonly_query"] as const) {
    const client = mockClient({ messages: [message("gmail-1")] });
    const result = await reconcileGmailSentByOutboxRef({
      client,
      target,
      mode,
      scope: mode === "gmail_readonly_query" ? GMAIL_READONLY_SCOPE : GMAIL_METADATA_SCOPE,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.providerMessageId, "gmail-1");
    assert.equal(result.deliveredRfcMessageId, "<rewritten@mail.gmail.com>");
    assert.equal(client.listRequests.every((request) => {
      const row = request as { q?: string; labelIds?: string[] };
      if (mode === "gmail_metadata_bounded") return row.q === undefined && row.labelIds?.[0] === "SENT";
      return typeof row.q === "string" && row.labelIds?.[0] === "SENT";
    }), true);
    assert.deepEqual((client.getRequests[0] as { metadataHeaders: string[] }).metadataHeaders, [...GMAIL_RECONCILE_METADATA_HEADERS]);
  }
});

test("missing, duplicate, wrong ref, From, To, or Subject fail closed", async () => {
  const cases: Array<{ headerPatch: Record<string, string | string[]>; extra?: GmailMetadataMessage[] }> = [
    { headerPatch: { [EMAIL_OUTBOX_REF_HEADER]: "" } },
    { headerPatch: { [EMAIL_OUTBOX_REF_HEADER]: [REF, REF] } },
    { headerPatch: { [EMAIL_OUTBOX_REF_HEADER]: "oro-outbox:other" } },
    { headerPatch: { From: "Other <other@orosvc.com>" } },
    { headerPatch: { To: "other@gmail.com" } },
    { headerPatch: { Subject: "[A9-TEST] Tax Invoice OTHER" } },
  ];
  for (const item of cases) {
    const client = mockClient({ messages: [message("gmail-bad", { headerPatch: item.headerPatch })] });
    const result = await reconcileGmailSentByOutboxRef({
      client,
      target,
      mode: "gmail_metadata_bounded",
      scope: GMAIL_METADATA_SCOPE,
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.reason, "manual_reconcile_required");
  }
  const duplicate = mockClient({
    messages: [message("gmail-1"), message("gmail-2")],
  });
  const multi = await reconcileGmailSentByOutboxRef({
    client: duplicate,
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(multi.ok, false);
});

test("truncated pagination, permission errors, and API errors stay manual", async () => {
  const truncated = await reconcileGmailSentByOutboxRef({
    client: {
      async getProfile() { return { emailAddress: MAILBOX }; },
      async listMessages(request) {
        const page = request.pageToken ? Number(request.pageToken) : 0;
        return { messages: [{ id: `gmail-loop-${page}` }], nextPageToken: String(page + 1) };
      },
      async getMessage(request) { return message(request.id, { headerPatch: { [EMAIL_OUTBOX_REF_HEADER]: `oro-outbox:${request.id}` } }); },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(truncated.ok, false);
  if (!truncated.ok) assert.equal(truncated.detail, "pagination_truncated");

  const permission = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-1")], listError: new Error("permission denied 403") }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(permission.ok, false);
  if (!permission.ok) assert.equal(permission.detail, "gmail_permission_error");

  const api = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-1")], getError: new Error("backend 500") }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(api.ok, false);

  const mailbox = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-1")], profile: "other@orosvc.com" }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(mailbox.ok, false);
});

test("F22 rejects multi-address envelopes, missing dates, and duplicate refs with different envelopes", async () => {
  const multiFrom = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-from", { headerPatch: { From: "Emoro Building <info.emoro@orosvc.com>, Other <other@orosvc.com>" } })] }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(multiFrom.ok, false);

  const spaceTo = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-to", { headerPatch: { To: "zhuyubskl@gmail.com other@gmail.com" } })] }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(spaceTo.ok, false);

  const trailingFrom = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-trail", { headerPatch: { From: "Emoro <info.emoro@orosvc.com> other@example.invalid" } })] }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(trailingFrom.ok, false);
  if (!trailingFrom.ok) assert.equal(trailingFrom.reason, "manual_reconcile_required");

  const missingDate = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-date", { internalDate: null })] }),
    target,
    mode: "gmail_readonly_query",
    scope: GMAIL_READONLY_SCOPE,
  });
  assert.equal(missingDate.ok, false);

  const outside = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-old", { internalDate: String(Date.parse(CLAIMED_AT) - 60 * 60 * 1000) })] }),
    target,
    mode: "gmail_readonly_query",
    scope: GMAIL_READONLY_SCOPE,
  });
  assert.equal(outside.ok, false);

  const duplicateRef = await reconcileGmailSentByOutboxRef({
    client: mockClient({
      messages: [
        message("gmail-1"),
        message("gmail-2", { headerPatch: { From: "Other <other@orosvc.com>", Subject: "[A9-TEST] Other" } }),
      ],
    }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(duplicateRef.ok, false);

  const unverified = await reconcileGmailSentByOutboxRef({
    client: mockClient({ messages: [message("gmail-norfc", { headerPatch: { "Message-ID": "" } })] }),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(unverified.ok, true);
  if (unverified.ok) assert.equal(unverified.deliveredRfcMessageId, "");
});

test("subject-only or historical Message-ID never counts as a unique match", async () => {
  const client = mockClient({
    messages: [message("gmail-hist", {
      headerPatch: {
        [EMAIL_OUTBOX_REF_HEADER]: "oro-outbox:someone-else",
        "Message-ID": "<a9-outbox-known@orosvc.com>",
      },
    })],
  });
  const result = await reconcileGmailSentByOutboxRef({
    client,
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
  });
  assert.equal(result.ok, false);
});
