/** Old /jobs/depart links. Every original query value is kept, and depart is set to 1. */
export function departRedirectTarget(search: Record<string, string | string[] | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value == null) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
  }
  params.set("depart", "1");
  return `/internal/sms-reply?${params.toString()}`;
}
