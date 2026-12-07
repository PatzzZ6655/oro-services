import { emailBodyHtml, type MailCompany } from "@/lib/email-signature";

export function EmailHtmlPreview({ text, company }: { text: string; company: MailCompany }) {
  if (!text.trim()) return null;
  return (
    <div className="overflow-x-auto rounded-2xl border border-black bg-white p-4" aria-label="Email preview">
      <div dangerouslySetInnerHTML={{ __html: emailBodyHtml(text, company) }} />
    </div>
  );
}
