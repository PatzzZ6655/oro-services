export type MailCompany = "emoro" | "emporo";

const companies = {
  emoro: {
    name: "Emoro Building",
    legal: "Emoro Building Pty Ltd",
    email: "info.emoro@orosvc.com",
    abn: "36 695 596 019",
    border: "rgb(202,53,0)",
    logo: "https://ci3.googleusercontent.com/mail-sig/AIorK4xQZ-E128dy4fxl_1_qU8TX6UdPtfnLXHjBjav4OWxFDBFnGtF1UqePJ3fASbR7GV37n9kJjG-cDDa4",
  },
  emporo: {
    name: "Emporo Plumbing",
    legal: "Emporo Plumbing Pty Ltd",
    email: "info.emporo@orosvc.com",
    abn: "63 695 532 944",
    border: "rgb(30,64,175)",
    logo: "https://ci3.googleusercontent.com/mail-sig/AIorK4zVoe0BfUVqJ-UTEhHYTCf7Z40s7zqzI1s3YsT3rFEZnStOfjO2-2Q21LcnAT6u8R6Y1S0_WDEFXLpq",
  },
} as const;

export function mailCompany(brand: string): MailCompany {
  return /emporo/i.test(brand) ? "emporo" : "emoro";
}

/** The Gmail signature. The table markup matches the live signature. */
export function emailSignatureHtml(company: MailCompany): string {
  const row = companies[company];
  return `<table cellpadding="0" cellspacing="0" border="0" style="font-size:medium;color:rgb(85,85,85);border-collapse:collapse"><tr><td style="padding:0 12px 0 0;vertical-align:middle;border-right:1px solid ${row.border}"><img width="96" height="32" alt="${row.name} logo" src="${row.logo}"></td><td style="padding:0 0 0 14px;vertical-align:middle;font-size:12px;line-height:18px"><div style="font-size:13px;font-weight:bold;color:rgb(51,51,51);line-height:20px">${row.legal}</div><div><span style="color:rgb(153,153,153)">P</span>&nbsp;&nbsp;<a href="tel:+61430016655" style="color:rgb(85,85,85);text-decoration:none">0430 016 655</a></div><div><span style="color:rgb(153,153,153)">E</span>&nbsp;&nbsp;<a href="mailto:${row.email}" style="color:rgb(85,85,85);text-decoration:none">${row.email}</a></div><div><span style="color:rgb(153,153,153)">W</span>&nbsp;&nbsp;<a href="https://www.orosvc.com" style="color:rgb(85,85,85);text-decoration:none">www.orosvc.com</a></div><div style="font-size:11px;color:rgb(153,153,153);line-height:17px">ABN ${row.abn}</div></td></tr></table>`;
}

const signatureLine = /^(?:--|Emoro Building Pty Ltd|Emporo Plumbing Pty Ltd|P\s{2,}\d|E\s{2,}\S|W\s{2,}\S|ABN\b|Phone:\s|Email:\s)/;

/** Drops a trailing text signature. Kind regards and the brand stay. */
export function stripTextSignature(plain: string): string {
  const lines = plain.replace(/\r\n/g, "\n").split("\n");
  let end = lines.length;
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (!signatureLine.test(trimmed)) continue;
    const rest = lines.slice(index).every((line) => {
      const text = line.trim();
      return text === "" || signatureLine.test(text);
    });
    if (rest) {
      end = index;
      break;
    }
  }
  while (end > 0 && !(lines[end - 1] ?? "").trim()) end -= 1;
  return lines.slice(0, end).join("\n");
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** HTML for a plain company email. The text signature is replaced by the logo table. */
export function emailBodyHtml(plain: string, company: MailCompany): string {
  const kept = stripTextSignature(plain).trim();
  const blocks = kept ? kept.split(/\n{2,}/) : [];
  const parts = blocks.map((block) => `<p style="margin:0 0 16px">${escapeHtml(block).replace(/\n/g, "<br>")}</p>`);
  parts.push(emailSignatureHtml(company));
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">${parts.join("")}</div>`;
}
