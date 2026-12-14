/**
 * Paragraph layout for a tenant or property-manager text.
 * The words stay as they are. The greeting stands alone, a review link
 * sits on the line after its colon, and a "- Brand" sign-off stands alone.
 */
export function formatTenantSms(text: string): string {
  const raw = text.replace(/\r\n/g, "\n").trim();
  if (!raw || !/^hi\b/i.test(raw)) return raw;

  const greeted = /^(Hi(?:\s+[^,\n]+)?),\s*/i.exec(raw);
  const greeting = greeted ? `${greeted[1]},` : "";
  let body = greeted ? raw.slice(greeted[0].length) : raw;

  const signed = body.match(/\s-\s+([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)+)\s*$/);
  const signOff = signed?.[1] ? `- ${signed[1]}` : "";
  if (signed) body = body.slice(0, signed.index).trim();

  const links: string[] = [];
  body = body.replace(/([^.!?\n]*:\s*)(https?:\/\/\S+)/g, (_all, lead: string, url: string) => {
    links.push(`${lead.trim()}\n${url}`);
    return "";
  });

  let voucher = "";
  const thanks = body.match(/\s+(As a thank-you,[\s\S]*)$/);
  if (thanks?.[1]) {
    voucher = thanks[1].trim();
    body = body.slice(0, thanks.index).trim();
  }

  body = tidyParagraph(capitaliseStart(body));
  const parts = [greeting, body, ...links, voucher, signOff].filter((part) => part.trim());
  return parts.join("\n\n");
}

function capitaliseStart(text: string): string {
  return text.replace(/^([^\nA-Za-z]*)([a-z])/, (_all, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`);
}

function tidyParagraph(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
