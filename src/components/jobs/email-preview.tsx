import { emailBodyHtml, type MailCompany } from "@/lib/email-signature";

export function EmailHtmlPreview({ text, company, html }: { text: string; company: MailCompany; html?: string }) {
  if (!text.trim()) return null;
  return (
    <div className="overflow-x-auto rounded-2xl border border-black bg-white p-4" aria-label="Email preview">
      <div dangerouslySetInnerHTML={{ __html: html || emailBodyHtml(text, company) }} />
    </div>
  );
}
