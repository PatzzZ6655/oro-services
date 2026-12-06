/** Make strings this app must keep. This file is not written into a Word document. */

export const quoteRawStrings = [
  "customer_name",
  "property_address",
  "quote_number",
  "issue_date",
  "valid_until",
  "variation_threshold",
  "stimated_total",
  "Amount_estimate",
] as const;

export const quoteAppPlaceholders = [
  "{{service_overview}}",
  "{{work_item_1_title}}",
  "{{work_item_1_desc}}",
  "{{work_item_2_title}}",
  "{{work_item_2_desc}}",
  "{{work_item_3_title}}",
  "{{work_item_3_desc}}",
  "{{main_materials}}",
  "{{job_specific_note_1}}",
  "{{job_specific_note_2}}",
  "{{job_specific_note_3}}",
] as const;

export const invoiceTokensByType = {
  general: ["customer_name", "property_address", "invoice_number", "invoice_date", "due_date", "total_inc_gst", "subtotal_ex_gst", "gst_amount"],
  deposit: ["client_name", "property_address", "invoice_no", "invoice_date", "deposit_due_date", "project_total_excl", "project_total_incl", "deposit_excl", "gst_on_deposit", "deposit_total_incl", "balance_incl"],
  final: ["customer_name", "property_address", "invoice_number", "invoice_date", "due_date", "total_inc_gst", "subtotal_ex_gst", "gst_amount"],
  stage1: ["customer_name", "property_address", "invoice_number", "project_total_ex_gst", "project_gst", "project_total_inc_gst", "invoice_date"],
  stage2: ["customer_name", "property_address", "invoice_number", "project_total_ex_gst", "project_gst", "project_total_inc_gst", "invoice_date"],
} as const;
