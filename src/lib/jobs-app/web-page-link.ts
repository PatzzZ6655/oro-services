/** Phone, SMS, and email links stay in the current app. Other pages open in a new tab. */
export function webPageLinkProps(href: string): { target?: "_blank"; rel?: string } {
  if (/^(tel|sms|mailto):/i.test(href.trim())) return {};
  return { target: "_blank", rel: "noopener noreferrer" };
}

export function openWebPage(href: string): void {
  if (/^(tel|sms|mailto):/i.test(href.trim())) {
    window.location.assign(href);
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}
