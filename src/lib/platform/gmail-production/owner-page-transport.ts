export const OWNER_PAGE_FETCH_TIMEOUT_MS = 75_000;

export type OwnerPageResponse = { status: number; body: Record<string, unknown> };

export async function ownerPageFetchJson(
  path: string,
  body: Record<string, unknown> | undefined,
  options: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<OwnerPageResponse> {
  const timeoutMs = options.timeoutMs ?? OWNER_PAGE_FETCH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await Promise.race([
      fetchImpl(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      }),
      new Promise<Response>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
    ]);
    const parsed = await Promise.race([
      response.json().catch(() => null) as Promise<Record<string, unknown> | null>,
      new Promise<null>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
    ]);
    if (!parsed) return { status: response.status || 599, body: { ok: false, reason: "response_unreadable" } };
    return { status: response.status, body: parsed };
  } catch (error) {
    const reason = error instanceof Error && error.name === "AbortError" ? "request_timeout" : "network_error";
    return { status: 599, body: { ok: false, reason } };
  } finally {
    clearTimeout(timer);
  }
}

export function closeOnlyConfirmed(response: OwnerPageResponse): boolean {
  const gates = Array.isArray(response.body.gates) ? response.body.gates as Array<Record<string, unknown>> : [];
  return response.status === 200
    && response.body.ok === true
    && response.body.sessionTerminal === true
    && gates.length === 2
    && gates.every((gate) => gate.sendEnabled === false && gate.revoked === true);
}

export function createCloseOnlyController(fetchJson: (path: string, body?: Record<string, unknown>) => Promise<OwnerPageResponse>) {
  let pending: Promise<OwnerPageResponse> | null = null;
  return {
    async close(sessionId: string): Promise<OwnerPageResponse> {
      if (!pending) {
        pending = fetchJson(`/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true&sessionId=${encodeURIComponent(sessionId)}`, {})
          .then((response) => {
            if (!closeOnlyConfirmed(response)) pending = null;
            return response;
          })
          .catch((error) => {
            pending = null;
            throw error;
          });
      }
      return pending;
    },
  };
}
