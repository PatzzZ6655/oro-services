import { contactRole } from "@/lib/jobs-app/contact-groups";
import type { Business } from "@/lib/jobs-app/types";
import { contactJobNames, invoicePropertyNames, jobAddressNames, jobPropertyNames, quotePropertyNames } from "@/lib/platform/catalog";
import {
  aftercareDates,
  checked,
  createdAt,
  dataStatus,
  dateEnd,
  dateStart,
  emailText,
  rollupEmail,
  rollupText,
  formulaDate,
  firstValue,
  jobContactState,
  notionId,
  numberText,
  phoneText,
  placeholderKind,
  plain,
  relationIds,
  selectName,
  urlText,
  type NotionPage,
} from "@/lib/platform/fields";

export type MappedContact = {
  notionId: string;
  business: Business;
  name: string;
  phone: string;
  email: string;
  role: "tenant" | "owner" | "neighbour" | "other" | "customer";
  createdAt: string;
  jobIds: string[];
  placeholder: "vacant" | "unknown" | null;
};

export type MappedProperty = { notionId: string; business: Business; address: string; createdAt: string };

export type MappedJob = {
  notionId: string;
  business: Business;
  title: string;
  description: string;
  status: string;
  priority: string;
  contactState: ReturnType<typeof jobContactState>;
  propertyId: string;
  customerId: string;
  scheduledAt: string;
  scheduledEnd: string;
  googleCalendarEventId: string;
  scheduledEmailSent: boolean;
  emailThreadId: string;
  emailMsgId: string;
  scheduleContactName: string;
  scheduleContactPhone: string;
  scheduleRecipient: string;
  completedAt: string;
  departedAt: string;
  keyPickupOn: string;
  keysReturned: boolean;
  keysReturnedAt: string;
  keyEmailStatus: string;
  neighbourContacted: string;
  neighbourContactedAt: string;
  rework: boolean;
  introEmailStatus: string;
  addressUrl: string;
  totalCostIncGst: string;
  createdAt: string;
  contactIds: string[];
  address: string;
  contactParty: "tenant" | "landlord" | "pm";
  emergency: boolean;
};

export type MappedQuote = {
  notionId: string;
  business: Business;
  quoteNumber: string;
  jobId: string;
  propertyId: string;
  customerId: string;
  status: string;
  pricingType: string;
  selectedOption: string;
  issueDate: string;
  quotedAmountExGst: string;
  optionAMin: string;
  optionAMax: string;
  optionBMin: string;
  optionBMax: string;
  note: string;
  createdAt: string;
  documents: MappedDocument[];
};

export type MappedInvoice = {
  notionId: string;
  business: Business;
  invoiceNumber: string;
  jobId: string;
  propertyId: string;
  customerId: string;
  status: string;
  invoiceType: string;
  issueDate: string;
  paidDate: string;
  /** Notion Due Date formula when the API returned it. Empty when the formula is missing. */
  dueDate: string;
  reminderSend: boolean;
  pmEmail: string;
  amountExGst: string;
  createdAt: string;
  documents: MappedDocument[];
};

export type MappedWarranty = {
  notionId: string;
  business: Business;
  warrantyNumber: string;
  jobId: string;
  status: string;
  aftercareStage: string;
  startDate: string;
  lastAftercareCompleted: string;
  createdAt: string;
  documents: MappedDocument[];
  sync: { reminder: string; due: string; end: string };
  computed: { reminder: string; due: string; end: string } | null;
};

export type MappedDocument = {
  id: string;
  business: Business;
  parentKind: "quote" | "invoice" | "warranty";
  parentId: string;
  label: string;
  externalId: string;
  url: string;
};

function propertiesOf(page: NotionPage): Record<string, unknown> {
  return page.properties ?? {};
}

function day(value: string): string {
  return value.trim().slice(0, 10);
}

export function mapProperty(business: Business, page: NotionPage): MappedProperty {
  const properties = propertiesOf(page);
  return {
    notionId: notionId(page.id),
    business,
    address: plain(properties.Address) || "Untitled property",
    createdAt: createdAt(page),
  };
}

export function mapCustomer(business: Business, page: NotionPage): MappedContact {
  const properties = propertiesOf(page);
  return {
    notionId: notionId(page.id),
    business,
    name: plain(properties.Customer) || plain(properties.Name) || "Customer",
    phone: phoneText(properties.Phone),
    email: emailText(properties.Email),
    role: "customer",
    createdAt: createdAt(page),
    jobIds: [],
    placeholder: null,
  };
}

export function mapContact(business: Business, page: NotionPage): MappedContact {
  const properties = propertiesOf(page);
  const name = plain(properties.Name);
  const email = emailText(properties.Email);
  return {
    notionId: notionId(page.id),
    business,
    name: name || "Contact",
    phone: phoneText(properties.Phone),
    email,
    role: contactRole(selectName(properties.Select)),
    createdAt: createdAt(page),
    jobIds: relationIds(firstValue(properties, contactJobNames)),
    placeholder: placeholderKind(name, email),
  };
}

export function mapJob(business: Business, page: NotionPage, people: readonly Pick<MappedContact, "notionId" | "name" | "email" | "placeholder">[]): MappedJob {
  const properties = propertiesOf(page);
  const linked = new Set(relationIds(properties.Contacts));
  const onJob = people.filter((person) => linked.has(person.notionId));
  const address = plain(firstValue(properties, jobAddressNames));
  return {
    notionId: notionId(page.id),
    business,
    title: plain(properties.Job) || "Untitled job",
    description: plain(properties["Job Description"]),
    status: dataStatus(selectName(properties.Status)),
    priority: selectName(properties["Priority Level"]),
    contactState: jobContactState(checked(properties["Vacant Collect Keys"]), onJob),
    propertyId: relationIds(firstValue(properties, jobPropertyNames))[0] ?? "",
    customerId: relationIds(properties.Customer)[0] ?? "",
    scheduledAt: dateStart(properties["Scheduled Date"]),
    scheduledEnd: dateEnd(properties["Scheduled Date"]),
    googleCalendarEventId: plain(properties["Google Calendar Event ID"]),
    scheduledEmailSent: checked(properties["Scheduled Email Send"]),
    emailThreadId: plain(properties["Email Thread ID"]),
    emailMsgId: plain(properties["Email Msg ID"]),
    scheduleContactName: rollupText(properties["Contacts Name (Rollup)"]) || rollupText(properties["Tenant Name (rollup)"]) || rollupText(properties["Contacts Rollup"]),
    scheduleContactPhone: rollupText(properties["Contact Phone"]),
    scheduleRecipient: rollupEmail(properties["PM Email (rollup)"]) || rollupEmail(properties["Customer Email"]),
    completedAt: dateStart(properties["Completed At"]),
    departedAt: dateStart(properties["Departed At"]),
    keyPickupOn: day(dateStart(properties["Key Pickup Date"])),
    keysReturned: checked(properties["Keys Returned"]),
    keysReturnedAt: dateStart(properties["Keys Returned At"]),
    keyEmailStatus: dataStatus(selectName(properties["Key Email Status"])),
    neighbourContacted: dataStatus(selectName(properties["Neighbour Contacted"])),
    neighbourContactedAt: dateStart(properties["Neighbour Contacted At"]),
    rework: checked(properties.Rework),
    introEmailStatus: dataStatus(selectName(properties["Intro Email status"])),
    addressUrl: urlText(properties["Address Link"]),
    totalCostIncGst: numberText(properties["Total Cost (inc GST)"]),
    createdAt: createdAt(page),
    contactIds: onJob.filter((person) => person.placeholder === null).map((person) => person.notionId),
    address,
    contactParty: contactPartyValue(selectName(properties["Contact Party"])),
    emergency: checked(properties.Emergency),
  };
}

export function contactPartyValue(name: string): "tenant" | "landlord" | "pm" {
  const text = name.trim().toLowerCase();
  if (text === "landlord") return "landlord";
  if (text === "pm") return "pm";
  return "tenant";
}

function documentsFrom(
  business: Business,
  parentKind: MappedDocument["parentKind"],
  parentId: string,
  properties: Record<string, unknown>,
  fields: { label: string; external?: string; url?: string }[],
): MappedDocument[] {
  const documents: MappedDocument[] = [];
  for (const field of fields) {
    const externalId = field.external ? plain(properties[field.external]) : "";
    const url = field.url ? urlText(properties[field.url]) : "";
    if (!externalId && !url) continue;
    documents.push({
      id: `${parentId}:${field.label}`,
      business,
      parentKind,
      parentId,
      label: field.label,
      externalId,
      url,
    });
  }
  return documents;
}

export function mapQuote(business: Business, page: NotionPage): MappedQuote {
  const properties = propertiesOf(page);
  const id = notionId(page.id);
  return {
    notionId: id,
    business,
    quoteNumber: plain(properties["Quote ID"]) || "Quote",
    jobId: relationIds(properties.Job)[0] || relationIds(properties["Job (sync)"])[0] || relationIds(properties["Job 1"])[0] || "",
    propertyId: relationIds(firstValue(properties, quotePropertyNames))[0] ?? "",
    customerId: relationIds(properties.Customer)[0] ?? "",
    status: dataStatus(selectName(properties.Status)),
    pricingType: selectName(properties["Pricing Type"]),
    selectedOption: selectName(properties["Selected Option"]),
    issueDate: day(dateStart(properties["Issue Date"])),
    quotedAmountExGst: numberText(properties["Quoted Amount"]),
    optionAMin: numberText(properties["Option A Min"]),
    optionAMax: numberText(properties["Option A Max"]),
    optionBMin: numberText(properties["Option B Min"]),
    optionBMax: numberText(properties["Option B Max"]),
    note: plain(properties["Quote Note"]),
    createdAt: createdAt(page),
    documents: documentsFrom(business, "quote", id, properties, [
      { label: "quote_doc", external: "Google Doc ID" },
      { label: "quote_pdf", external: "PDF ID" },
      { label: "quote_url", url: "URL (Quote)" },
      { label: "variation_1_doc", external: "Doc ID (Variation 1)" },
      { label: "variation_1_pdf", external: "PDF ID (Variation 1)" },
      { label: "variation_1_url", url: "URL (Variation 1)" },
      { label: "variation_2_doc", external: "Doc ID (Variation 2)" },
      { label: "variation_2_pdf", external: "PDF ID (Variation 2)" },
      { label: "variation_2_url", url: "URL (Variation 2)" },
      { label: "aftercare_doc", external: "Doc ID (Aftercare)" },
      { label: "aftercare_pdf", external: "PDF (Aftercare)" },
      { label: "aftercare_url", url: "URL (Aftercare)" },
    ]),
  };
}

export function mapInvoice(business: Business, page: NotionPage): MappedInvoice {
  const properties = propertiesOf(page);
  const id = notionId(page.id);
  return {
    notionId: id,
    business,
    invoiceNumber: plain(properties["Invoice ID"]) || plain(properties["Invoice ID (text)"]) || "Invoice",
    jobId: relationIds(properties.Job)[0] ?? "",
    propertyId: relationIds(firstValue(properties, invoicePropertyNames))[0] ?? "",
    customerId: relationIds(properties["Customer (PM)"])[0] ?? "",
    status: dataStatus(selectName(properties.Status)),
    invoiceType: selectName(properties["Invoice Type"]),
    issueDate: day(dateStart(properties["Issue Date"])),
    paidDate: day(dateStart(properties["Paid Date"])),
    dueDate: day(formulaDate(properties["Due Date"])),
    reminderSend: checked(properties["reminder send"]),
    pmEmail: rollupEmail(properties["PM Email"]),
    amountExGst: numberText(properties["Invoice Amount (Exc.GST)"]),
    createdAt: createdAt(page),
    documents: documentsFrom(business, "invoice", id, properties, [
      { label: "deposit_doc", external: "Doc ID (Deposit Invoice)" },
      { label: "deposit_pdf", external: "PDF ID (Deposit)" },
      { label: "deposit_url", url: "URL Deposit" },
      { label: "stage_1_doc", external: "Doc ID (Stage 1)" },
      { label: "stage_1_pdf", external: "PDF ID (Satge 1)" },
      { label: "stage_1_url", url: "URL (Stage 1)" },
      { label: "stage_2_doc", external: "Doc ID (Stage 2)" },
      { label: "stage_2_pdf", external: "PDF ID (Stage 2)" },
      { label: "stage_2_url", url: "URL (Stage 2)" },
      { label: "final_doc", external: "Doc ID (Final Invoice)" },
      { label: "final_pdf", external: "PDF ID (Final)" },
      { label: "final_url", url: "URL Final" },
      { label: "general_doc", external: "Doc ID (General)" },
    ]),
  };
}

export function mapWarranty(business: Business, page: NotionPage): MappedWarranty {
  const properties = propertiesOf(page);
  const id = notionId(page.id);
  const start = day(dateStart(properties["Start Date"]));
  return {
    notionId: id,
    business,
    warrantyNumber: plain(properties["Warranty ID"]) || "Warranty",
    jobId: relationIds(properties.Job)[0] ?? "",
    status: dataStatus(selectName(properties["Warrenty Status"])),
    aftercareStage: dataStatus(selectName(properties["Aftercare Status"])),
    startDate: start,
    lastAftercareCompleted: day(dateStart(properties["Last Aftercare Completed"])),
    createdAt: createdAt(page),
    documents: documentsFrom(business, "warranty", id, properties, [
      { label: "aftercare_ticket_doc", external: "Doc ID (aftercare ticket)" },
      { label: "aftercare_ticket_pdf", external: "PDF ID (aftercare ticket)" },
      { label: "aftercare_ticket_url", url: "URL (aftercare ticket)" },
    ]),
    sync: {
      reminder: day(dateStart(properties["Aftercare Reminder Date (sync)"])),
      due: day(dateStart(properties["Next Aftercare Due (sync)"])),
      end: day(dateStart(properties["End Date (sync)"])),
    },
    computed: aftercareDates(start),
  };
}
