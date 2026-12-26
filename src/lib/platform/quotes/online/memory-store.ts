import type { OnlineQuoteStore } from "@/lib/platform/quotes/online/store";
import type { QuoteAcceptanceAudit, QuoteLinkRow, QuoteOtpChallenge } from "@/lib/platform/quotes/online/types";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function createMemoryOnlineQuoteStore(): OnlineQuoteStore {
  const links = new Map<string, QuoteLinkRow>();
  const byHash = new Map<string, string>();
  const otps = new Map<string, QuoteOtpChallenge>();
  const audits: QuoteAcceptanceAudit[] = [];

  return {
    async insertLink(row) {
      links.set(row.id, clone(row));
      byHash.set(row.tokenHash, row.id);
    },
    async updateLink(row) {
      links.set(row.id, clone(row));
      byHash.set(row.tokenHash, row.id);
    },
    async findLinkById(id) {
      const row = links.get(id);
      return row ? clone(row) : null;
    },
    async findLinkByTokenHash(tokenHash) {
      const id = byHash.get(tokenHash);
      if (!id) return null;
      const row = links.get(id);
      return row ? clone(row) : null;
    },
    async insertOtp(row) {
      otps.set(row.id, clone(row));
    },
    async updateOtp(row) {
      otps.set(row.id, clone(row));
    },
    async latestOtp(quoteLinkId, email) {
      const matches = [...otps.values()]
        .filter((row) => row.quoteLinkId === quoteLinkId && row.email === email)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return matches[0] ? clone(matches[0]) : null;
    },
    async consumeOpenOtps(quoteLinkId, nowIso) {
      for (const [id, row] of otps) {
        if (row.quoteLinkId === quoteLinkId && !row.consumedAt) {
          otps.set(id, { ...row, consumedAt: nowIso });
        }
      }
    },
    async insertAudit(row) {
      audits.push(clone(row));
    },
    async listAudit(quoteLinkId) {
      return audits.filter((row) => row.quoteLinkId === quoteLinkId).map(clone);
    },
  };
}

const globalStore = globalThis as typeof globalThis & { __oroOnlineQuoteStore?: OnlineQuoteStore };

export function memoryOnlineQuoteStore(): OnlineQuoteStore {
  globalStore.__oroOnlineQuoteStore ??= createMemoryOnlineQuoteStore();
  return globalStore.__oroOnlineQuoteStore;
}

export function resetMemoryOnlineQuoteStore(): void {
  globalStore.__oroOnlineQuoteStore = createMemoryOnlineQuoteStore();
}
