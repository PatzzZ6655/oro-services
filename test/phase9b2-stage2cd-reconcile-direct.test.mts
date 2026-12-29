import assert from "node:assert/strict";
import test from "node:test";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import {
  GMAIL_METADATA_SCOPE,
  reconcileGmailSentByOutboxRef,
  type GmailMetadataMessage,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";

const claimedAt = new Date().toISOString();
const target = {
  reconciliationRef: "oro-outbox:target",
  from: "Emoro Building <info.emoro@orosvc.com>",
  to: "zhuyubskl@gmail.com",
  subject: "Tax Invoice TEST_INV_R7224313181",
  claimedAt,
  mailbox: "pat.z@orosvc.com",
};

function message(id: string, patch: Partial<GmailMetadataMessage> & { ref?: string; ageMs?: number } = {}): GmailMetadataMessage {
  return {
    id,
    labelIds: patch.labelIds ?? ["SENT"],
    internalDate: String(Date.now() - (patch.ageMs ?? 0)),
    payload: {
      headers: [
        { name: EMAIL_OUTBOX_REF_HEADER, value: patch.ref ?? (id === "target-id" ? target.reconciliationRef : `other-${id}`) },
        { name: "Message-ID", value: `<${id}@mail.gmail.com>` },
        { name: "From", value: target.from },
        { name: "To", value: target.to },
        { name: "Subject", value: target.subject },
      ],
    },
  };
}

function client(messages: GmailMetadataMessage[], gets: string[]): GmailReconcileClient {
  return {
    async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
    async listMessages() { return { messages: messages.map((item) => ({ id: item.id })), nextPageToken: null }; },
    async getMessage(request) {
      gets.push(request.id);
      const found = messages.find((item) => item.id === request.id);
      if (!found) throw new Error("404 not found");
      return found;
    },
  };
}

test("stored provider id confirms with one target GET across 768 older messages", async () => {
  const older = Array.from({ length: 768 }, (_, index) => message(`old-${index}`, { ageMs: 60 * 60 * 1000 }));
  const gets: string[] = [];
  const result = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id"), ...older], gets),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(result.ok, true);
  assert.equal(gets.filter((id) => id === "target-id").length, 1);
});

test("direct reconcile stays unknown for duplicate, wrong mailbox fields, missing ref, and timeout", async () => {
  const duplicateGets: string[] = [];
  const duplicate = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id"), message("other", { ref: target.reconciliationRef })], duplicateGets),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(duplicate.ok, false);

  const missing = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id", { ref: "" })], []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(missing.ok, false);

  const forbidden = await reconcileGmailSentByOutboxRef({
    client: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [] }; },
      async getMessage() { throw new Error("permission denied 403"); },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.detail, "gmail_permission_error");

  const wrongTime = await reconcileGmailSentByOutboxRef({
    client: client([message("target-id", { ageMs: 60 * 60 * 1000 })], []),
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(wrongTime.ok, false);

  const timeout = await reconcileGmailSentByOutboxRef({
    client: {
      async getProfile() { return { emailAddress: "pat.z@orosvc.com" }; },
      async listMessages() { return { messages: [] }; },
      async getMessage() { throw new Error("gmail_timeout"); },
    },
    target,
    mode: "gmail_metadata_bounded",
    scope: GMAIL_METADATA_SCOPE,
    storedProviderMessageId: "target-id",
  });
  assert.equal(timeout.ok, false);
  if (!timeout.ok) assert.equal(timeout.detail, "gmail_timeout");
});
