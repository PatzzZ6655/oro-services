import type { ContactJobInput } from "@/lib/platform/contacts/plan";

/**
 * Jane_34 Darwin Rd, Boronia_Roof vent.
 * Unknown* is the placeholder already on the job.
 * Frances has a phone. Kieran and Lauren are email only.
 * The phone and emails here are stand-ins, not the live contact details.
 * Frances already has a Make Google contact, so her row is an update.
 */
export const darwinContactJob: ContactJobInput = {
  id: "fixture-darwin",
  business: "emoro",
  title: "Jane_34 Darwin Rd, Boronia_Roof vent",
  address: "34 Darwin Rd, Boronia VIC 3155",
  description: "Roof vent",
  status: "New Work Order",
  tenants: [
    { notionId: "fixture-unknown", name: "Unknown*", phone: "0400 000 000", email: "unknown@gmail.com", role: "tenant", googleContactId: "" },
    { notionId: "fixture-frances", name: "Frances Quittner", phone: "0412 345 678", email: "", role: "tenant", googleContactId: "people/c-darwin-frances" },
    { notionId: "fixture-kieran", name: "Kieran Quittner", phone: "", email: "kieran.quittner@example.com", role: "tenant", googleContactId: "" },
    { notionId: "fixture-lauren", name: "Lauren Quittner", phone: "", email: "lauren.quittner@example.com", role: "tenant", googleContactId: "" },
  ],
};

/** Unit numbers stay in the family name. */
export const unitContactJob: ContactJobInput = {
  id: "fixture-unit",
  business: "emoro",
  title: "Unit example",
  address: "Unit 2/16 Simpsons Rd, Box Hill VIC 3128",
  description: "Leaking tap\nunder the sink",
  status: "New Work Order",
  tenants: [
    { notionId: "fixture-unit-tenant", name: "Kathy", phone: "0398765432", email: "", role: "tenant", googleContactId: "" },
  ],
};

export const exampleContactJobs: ContactJobInput[] = [darwinContactJob, unitContactJob];
