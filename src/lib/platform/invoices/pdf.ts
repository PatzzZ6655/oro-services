import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";

export type InvoiceSaveTarget = {
  folder: string;
  fileName: string;
  saved: false;
};

const folders = {
  emoro: { root: "Emoro Tax Invoice", recent: "Emoro Recently", brand: "Emoro Building" },
  emporo: { root: "Emporo Tax Invoice", recent: "Emporo Recently", brand: "Emporo Plumbing" },
} as const;

/** Where a newly issued PDF would be filed. The live Recently folders are not written. */
export function invoiceSaveTarget(input: { business: InvoiceBusiness; printed: string; address: string; issueDate: string }): InvoiceSaveTarget {
  const company = folders[input.business];
  const address = (input.address.trim() || "No address").replace(/[\\/]/g, "-");
  return {
    folder: `${company.root} / ${company.recent}`,
    fileName: `${input.printed}_${address}_${input.issueDate}_${company.brand}.pdf`,
    saved: false,
  };
}

function latin(value: string): string {
  return value.replace(/[^\n\r\t\x20-\x7e\u00a0-\u00ff]/g, "");
}

/** A preview PDF. It is not the Tax Invoice template, and it is not uploaded. */
export async function renderInvoicePreview(input: {
  business: InvoiceBusiness;
  printed: string;
  customer: string;
  address: string;
  description: string;
  amountEx: string;
  gst: string;
  total: string;
  due: string;
  folder: string;
  fileName: string;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const brand = folders[input.business].brand;
  const lines = [
    [bold, 16, brand],
    [font, 11, "Shadow preview. This file was not saved to Drive."],
    [bold, 13, input.printed],
    [font, 11, `Customer: ${input.customer || "No customer"}`],
    [font, 11, `Address: ${input.address || "No address"}`],
    [font, 11, `Work: ${input.description || "No description"}`],
    [font, 11, `Ex GST ${input.amountEx}`],
    [font, 11, `GST ${input.gst}`],
    [font, 11, `Total ${input.total}`],
    [font, 11, `Due ${input.due}`],
    [font, 11, `Would be saved in ${input.folder}`],
    [font, 11, input.fileName],
  ] as const;
  let y = 780;
  for (const [face, size, text] of lines) {
    page.drawText(latin(text).slice(0, 180), { x: 48, y, size, font: face, color: rgb(0.06, 0.09, 0.16) });
    y -= size + 14;
  }
  return doc.save();
}
