import { isTestJob } from "@/lib/platform/test-job";

export const smsReplyBrands = {
  emoro: "Emoro Building",
  emporo: "Emporo Plumbing",
} as const;

export type SmsReplyBrand = keyof typeof smsReplyBrands;

/** iOS Messages compose with the body filled in and no recipient. */
export function smsBodyHref(body: string): string {
  return `sms:&body=${encodeURIComponent(body)}`;
}

/**
 * A TEST job keeps a numbered sms: link only when every number is 0430016655.
 * A link with no number is unchanged. Any other number is removed.
 */
export function smsTestComposeHref(testJob: boolean, href: string, phones: readonly string[]): string {
  if (!testJob || !href) return href;
  if (phones.length === 0) return href;
  return phones.every((phone) => isTestJob(phone)) ? href : "";
}

/** Keys this page may have stored. Other app keys are left alone. */
export function isSmsReplyStorageKey(key: string): boolean {
  return key.startsWith("oro.sms") || key.includes("sms-reply");
}

export function clearSmsReplyStorage(stores: Array<{ length: number; key(index: number): string | null; removeItem(key: string): void } | null>): void {
  for (const store of stores) {
    if (!store) continue;
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key && isSmsReplyStorageKey(key)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  }
}
