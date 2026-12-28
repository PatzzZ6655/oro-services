export const GMAIL_LIST_FIELDS = "messages(id),nextPageToken,resultSizeEstimate";

export type GmailResponseDiagnostics = {
  kind: string;
  httpStatus: number | null;
  contentType: string;
  bodyLength: number;
  requestedFields: string;
  responseShape: string;
};

export type GmailListParseSuccess = {
  ok: true;
  messages: readonly { id: string }[];
  nextPageToken: string;
  resultSizeEstimate: number | null;
};

export type GmailParseFailure = {
  ok: false;
  reason: "response_invalid";
  diagnostics: GmailResponseDiagnostics;
};

function diagnostics(input: {
  kind: string;
  httpStatus?: number | null;
  contentType?: string;
  body: string;
  requestedFields: string;
  responseShape: string;
}): GmailResponseDiagnostics {
  return {
    kind: input.kind,
    httpStatus: input.httpStatus ?? null,
    contentType: (input.contentType ?? "").slice(0, 80),
    bodyLength: input.body.length,
    requestedFields: input.requestedFields,
    responseShape: input.responseShape,
  };
}

function fail(input: {
  kind: string;
  httpStatus?: number | null;
  contentType?: string;
  body: string;
  requestedFields: string;
  responseShape: string;
}): GmailParseFailure {
  return { ok: false, reason: "response_invalid", diagnostics: diagnostics(input) };
}

function shapeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Strict JSON.parse. Empty, whitespace-only, truncated, or non-JSON bodies fail closed. */
export function parseStrictJsonObject(input: {
  body: string;
  httpStatus?: number | null;
  contentType?: string;
  requestedFields: string;
}): { ok: true; value: Record<string, unknown> } | GmailParseFailure {
  const body = input.body;
  if (body.length === 0) {
    return fail({ ...input, body, kind: "empty_body", responseShape: "empty" });
  }
  if (!body.trim()) {
    return fail({ ...input, body, kind: "whitespace_body", responseShape: "whitespace" });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    const truncated = body.trim().startsWith("{") || body.trim().startsWith("[");
    return fail({
      ...input,
      body,
      kind: truncated ? "truncated_json" : "non_json",
      responseShape: truncated ? "truncated" : "non_json",
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail({ ...input, body, kind: "non_object", responseShape: shapeOf(parsed) });
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

export function parseGmailListResponse(input: {
  body: string;
  httpStatus?: number | null;
  contentType?: string;
}): GmailListParseSuccess | GmailParseFailure {
  const parsed = parseStrictJsonObject({
    ...input,
    requestedFields: GMAIL_LIST_FIELDS,
  });
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  const nextPageToken = typeof value.nextPageToken === "string" ? value.nextPageToken.trim() : "";
  const estimateRaw = value.resultSizeEstimate;
  const hasEstimate = Object.prototype.hasOwnProperty.call(value, "resultSizeEstimate");
  const resultSizeEstimate = typeof estimateRaw === "number" && Number.isFinite(estimateRaw) ? estimateRaw : null;
  const rawMessages = value.messages;
  const messages: { id: string }[] = [];
  if (rawMessages !== undefined && rawMessages !== null) {
    if (!Array.isArray(rawMessages)) {
      return fail({
        ...input,
        kind: "messages_not_array",
        requestedFields: GMAIL_LIST_FIELDS,
        responseShape: shapeOf(rawMessages),
      });
    }
    for (const item of rawMessages) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return fail({
          ...input,
          kind: "message_id_invalid",
          requestedFields: GMAIL_LIST_FIELDS,
          responseShape: "messages_item",
        });
      }
      const id = typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id.trim() : "";
      if (!id) {
        return fail({
          ...input,
          kind: "message_id_missing",
          requestedFields: GMAIL_LIST_FIELDS,
          responseShape: "messages_item",
        });
      }
      messages.push({ id });
    }
  }
  const terminalEmpty = messages.length === 0 && !nextPageToken;
  if (terminalEmpty) {
    if (!hasEstimate || resultSizeEstimate !== 0) {
      return fail({
        ...input,
        kind: "empty_list_estimate_invalid",
        requestedFields: GMAIL_LIST_FIELDS,
        responseShape: hasEstimate ? "empty_list_nonzero_or_invalid_estimate" : "empty_list_missing_estimate",
      });
    }
  }
  return { ok: true, messages, nextPageToken, resultSizeEstimate };
}

export function parseGmailGetMetadataResponse(input: {
  body: string;
  httpStatus?: number | null;
  contentType?: string;
}): { ok: true; value: Record<string, unknown> } | GmailParseFailure {
  return parseStrictJsonObject({
    ...input,
    requestedFields: "id,labelIds,internalDate,payload/headers",
  });
}

export function parseGmailSendResponse(input: {
  body: string;
  httpStatus?: number | null;
  contentType?: string;
}): { ok: true; id: string; threadId: string } | GmailParseFailure {
  const parsed = parseStrictJsonObject({
    ...input,
    requestedFields: "id,threadId",
  });
  if (!parsed.ok) return parsed;
  const id = typeof parsed.value.id === "string" ? parsed.value.id.trim() : "";
  if (!id) {
    return fail({
      ...input,
      kind: "send_id_missing",
      requestedFields: "id,threadId",
      responseShape: "object",
    });
  }
  const threadId = typeof parsed.value.threadId === "string" ? parsed.value.threadId.trim() : "";
  return { ok: true, id, threadId };
}
