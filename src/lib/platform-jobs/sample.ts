import { addCalendarDays, isRealCalendarDate } from "@/lib/appointments";
import { aftercareDates } from "@/lib/platform/fields";

/**
 * Fixture jobs for the staff jobs-board mockup.
 * Dates are offsets from the Melbourne day passed in, so Today and This week
 * stay meaningful. This module does not read a database or call Notion.
 */

export type ScanStatus =
  | "contacting_tenant"
  | "scheduled"
  | "in_progress"
  | "to_invoice"
  | "invoiced"
  | "overdue"
  | "paid"
  | "bad_debt"
  | "other";

export type ContactState = "has_contact" | "contact_pending" | "vacant_key_pickup";

export type BusinessId = "emoro" | "emporo";

export const scanOrder: ScanStatus[] = [
  "contacting_tenant",
  "scheduled",
  "in_progress",
  "to_invoice",
  "invoiced",
  "overdue",
  "paid",
];

export const scanLabels: Record<ScanStatus, string> = {
  contacting_tenant: "Contacting tenant",
  scheduled: "Scheduled",
  in_progress: "In progress",
  to_invoice: "To invoice",
  invoiced: "Invoiced",
  overdue: "Overdue",
  paid: "Paid",
  bad_debt: "Bad debt",
  other: "Other",
};

export const jobChips = [
  { id: "today", label: "Today" },
  { id: "week", label: "This week" },
  { id: "contacting", label: "Contacting tenant" },
  { id: "to_invoice", label: "To invoice" },
  { id: "overdue", label: "Overdue" },
  { id: "contact_pending", label: "Contact pending" },
  { id: "key_pickup", label: "Key pickup" },
  { id: "emoro", label: "Emoro" },
  { id: "emporo", label: "Emporo" },
] as const;

export type JobChip = (typeof jobChips)[number]["id"];

export type SampleQuote = {
  number: string;
  status: string;
  issueDate: string;
  amountExGst: number;
  note: string;
};

export type SampleInvoice = {
  number: string;
  status: string;
  invoiceType: string;
  issueDate: string;
  dueDate: string;
  paidDate: string;
  amountExGst: number;
};

export type SampleWarranty = {
  number: string;
  status: string;
  aftercareStage: string;
  startDate: string;
  reminderDate: string;
  dueDate: string;
  endDate: string;
};

export type SampleJob = {
  id: string;
  business: BusinessId;
  address: string;
  tenantName: string;
  tenantPhone: string;
  tenantEmail: string;
  notionStatus: string;
  /** Separate from status. A finished job can still carry this flag. */
  needsFollowUp?: boolean;
  scan: ScanStatus;
  scheduledOn: string;
  scheduledStart?: string;
  scheduledEnd?: string;
  keyCollectDate?: string;
  keyCollectTime?: string;
  keyReturnDate?: string;
  keyReturnTime?: string;
  waitingDate?: string;
  waitingTime?: string;
  calendarEventId?: string;
  emailThreadId?: string;
  propertyId?: string;
  pmName: string;
  pmEmail: string;
  amountIncGst: number | null;
  contactState: ContactState;
  contactParty?: "tenant" | "landlord" | "pm";
  emergency?: boolean;
  priority: string;
  rework: boolean;
  title: string;
  description: string;
  completedOn: string;
  departedOn: string;
  keyPickupOn: string;
  keysReturned: boolean;
  keysReturnedOn: string;
  keyEmailStatus: string;
  neighbourName: string;
  neighbourContacted: string;
  neighbourContactedOn: string;
  quote: SampleQuote | null;
  invoice: SampleInvoice | null;
  warranty: SampleWarranty | null;
};

type When = { kind: "today" } | { kind: "week"; weekday: number } | { kind: "offset"; days: number };

type SeedQuote = { number: string; status: string; issueOffset: number; amountExGst: number; note: string };

type SeedInvoice = {
  number: string;
  status: string;
  invoiceType: string;
  issueOffset: number;
  dueOffset: number;
  paidOffset: number | null;
  amountExGst: number;
};

type SeedWarranty = { number: string; status: string; aftercareStage: string; startOffset: number };

type Seed = {
  id: string;
  business: BusinessId;
  address: string;
  tenantName: string;
  tenantPhone: string;
  tenantEmail: string;
  notionStatus: string;
  scan: ScanStatus;
  when: When | null;
  pmName: string;
  pmEmail: string;
  contactState: ContactState;
  priority: string;
  rework: boolean;
  title: string;
  description: string;
  closed: boolean;
  keyPickup: boolean;
  keysReturned: boolean;
  keyEmailStatus: string;
  neighbourName: string;
  neighbourContacted: string;
  neighbourOffset: number | null;
  quote: SeedQuote | null;
  invoice: SeedInvoice | null;
  warranty: SeedWarranty | null;
};

const seeds: Seed[] = [
  {
    id: "richmond-tap",
    business: "emoro",
    address: "14 Docker Street, Richmond VIC 3121",
    tenantName: "Maya Chen",
    tenantPhone: "0400111201",
    tenantEmail: "maya.chen@example.com",
    notionStatus: "Contacting Tenant 1",
    scan: "contacting_tenant",
    when: { kind: "today" },
    pmName: "Harbour Property Group",
    pmEmail: "jobs@harbour-property.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: false,
    title: "Leaking kitchen tap",
    description: "Tenant reports a drip under the kitchen mixer. No ceiling stain noted.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: null,
    invoice: null,
    warranty: null,
  },
  {
    id: "footscray-hwu",
    business: "emporo",
    address: "8 Cowper Street, Footscray VIC 3011",
    tenantName: "Luis Romero",
    tenantPhone: "0400111202",
    tenantEmail: "luis.romero@example.com",
    notionStatus: "In Progress",
    scan: "in_progress",
    when: { kind: "today" },
    pmName: "Westside Realty",
    pmEmail: "repairs@westside-realty.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: false,
    title: "Replace hot water unit",
    description: "Existing unit is leaking at the base. Quote approved for a like-for-like replacement.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2408",
      status: "Approved",
      issueOffset: -6,
      amountExGst: 860,
      note: "Supply and install a 50L electric unit. Disposal of the old unit included.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "brunswick-bath",
    business: "emoro",
    address: "22 Lygon Street, Brunswick VIC 3056",
    tenantName: "Priya Nair",
    tenantPhone: "0400111203",
    tenantEmail: "priya.nair@example.com",
    notionStatus: "Time Confirming",
    scan: "scheduled",
    when: { kind: "today" },
    pmName: "Elm Property Management",
    pmEmail: "workorders@elm-property.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: false,
    title: "Bathroom waterproofing",
    description: "Ensuite floor needs a new membrane before the tiler returns. Time still to confirm with the tenant.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2411",
      status: "Approved",
      issueOffset: -11,
      amountExGst: 2200,
      note: "Strip floor tiles, new membrane, and make good ready for tiling.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "preston-waste",
    business: "emporo",
    address: "41 Murray Road, Preston VIC 3072",
    tenantName: "Unknown",
    tenantPhone: "",
    tenantEmail: "",
    notionStatus: "Contacting Tenant 0",
    scan: "contacting_tenant",
    when: { kind: "week", weekday: 2 },
    pmName: "Northline Property",
    pmEmail: "maintenance@northline-property.example",
    contactState: "contact_pending",
    priority: "",
    rework: false,
    title: "Blocked shower waste",
    description: "Work order arrived without a tenant name or phone. Waiting on the property manager.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: null,
    invoice: null,
    warranty: null,
  },
  {
    id: "carnegie-paint",
    business: "emoro",
    address: "9 Truganini Road, Carnegie VIC 3163",
    tenantName: "Helen Brooks",
    tenantPhone: "0400111205",
    tenantEmail: "helen.brooks@example.com",
    notionStatus: "In Progress (Purchase Material)",
    scan: "in_progress",
    when: { kind: "week", weekday: 4 },
    pmName: "Harbour Property Group",
    pmEmail: "jobs@harbour-property.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: false,
    title: "Patch and paint hallway",
    description: "Water stain along the hallway ceiling. Paint is on order and the return visit is this week.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2394",
      status: "Approved",
      issueOffset: -18,
      amountExGst: 1200,
      note: "Stain block, patch, and repaint the hallway ceiling and one wall.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "box-hill-gas",
    business: "emporo",
    address: "118 Station Street, Box Hill VIC 3128",
    tenantName: "Vacant",
    tenantPhone: "",
    tenantEmail: "",
    notionStatus: "Job Key Appointing",
    scan: "scheduled",
    when: { kind: "week", weekday: 1 },
    pmName: "Keystone Residential",
    pmEmail: "keys@keystone-residential.example",
    contactState: "vacant_key_pickup",
    priority: "Normal",
    rework: false,
    title: "Gas safety check",
    description: "Vacant rental. Collect the keys from the agency before the safety check.",
    closed: false,
    keyPickup: true,
    keysReturned: false,
    keyEmailStatus: "Sent",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2416",
      status: "Approved",
      issueOffset: -4,
      amountExGst: 180,
      note: "Standard rental gas safety check.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "sunshine-drain",
    business: "emoro",
    address: "5 Hampshire Road, Sunshine VIC 3020",
    tenantName: "Sam Okonkwo",
    tenantPhone: "0400111207",
    tenantEmail: "sam.okonkwo@example.com",
    notionStatus: "Mark as Job Finish",
    scan: "to_invoice",
    when: { kind: "week", weekday: 3 },
    pmName: "Westside Realty",
    pmEmail: "repairs@westside-realty.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: false,
    title: "Repair stormwater drain",
    description: "Broken section at the downpipe replaced. Site is clear. Invoice has not been raised.",
    closed: true,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2388",
      status: "Approved",
      issueOffset: -15,
      amountExGst: 1400,
      note: "Replace the damaged stormwater section and reconnect.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "stkilda-toilet",
    business: "emporo",
    address: "77 Barkly Street, St Kilda VIC 3182",
    tenantName: "Nora Blake",
    tenantPhone: "0400111208",
    tenantEmail: "nora.blake@example.com",
    notionStatus: "Invoicing",
    scan: "invoiced",
    when: { kind: "offset", days: -12 },
    pmName: "Elm Property Management",
    pmEmail: "workorders@elm-property.example",
    contactState: "has_contact",
    priority: "",
    rework: false,
    title: "Replace toilet suite",
    description: "New suite installed and tested. Invoice sent, still inside the payment window.",
    closed: true,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2370",
      status: "Approved",
      issueOffset: -20,
      amountExGst: 800,
      note: "Supply and install a close-coupled suite.",
    },
    invoice: {
      number: "INV-1884",
      status: "Sent",
      invoiceType: "Final",
      issueOffset: -5,
      dueOffset: 9,
      paidOffset: null,
      amountExGst: 800,
    },
    warranty: null,
  },
  {
    id: "coburg-fence",
    business: "emoro",
    address: "3 Sydney Road, Coburg VIC 3058",
    tenantName: "Andre Costa",
    tenantPhone: "0400111209",
    tenantEmail: "andre.costa@example.com",
    notionStatus: "Invoicing",
    scan: "overdue",
    when: { kind: "offset", days: -30 },
    pmName: "Harbour Property Group",
    pmEmail: "jobs@harbour-property.example",
    contactState: "has_contact",
    priority: "High",
    rework: false,
    title: "Fence and gate replacement",
    description: "Side fence and gate replaced. The final invoice is past its due date.",
    closed: true,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "Neighbour at number 5",
    neighbourContacted: "Spoke about the boundary line",
    neighbourOffset: -32,
    quote: {
      number: "Q-2310",
      status: "Approved",
      issueOffset: -48,
      amountExGst: 2000,
      note: "Replace the side fence and hang a new gate.",
    },
    invoice: {
      number: "INV-1840",
      status: "Overdue",
      invoiceType: "Final",
      issueOffset: -28,
      dueOffset: -14,
      paidOffset: null,
      amountExGst: 2000,
    },
    warranty: null,
  },
  {
    id: "northcote-hwu",
    business: "emporo",
    address: "16 High Street, Northcote VIC 3070",
    tenantName: "Jill Tran",
    tenantPhone: "0400111210",
    tenantEmail: "jill.tran@example.com",
    notionStatus: "Invoicing",
    scan: "paid",
    when: { kind: "offset", days: -21 },
    pmName: "Northline Property",
    pmEmail: "maintenance@northline-property.example",
    contactState: "has_contact",
    priority: "",
    rework: false,
    title: "Hot water service",
    description: "Continuous-flow unit installed. Invoice paid and the warranty has started.",
    closed: true,
    keyPickup: false,
    keysReturned: true,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2333",
      status: "Approved",
      issueOffset: -34,
      amountExGst: 1800,
      note: "Supply and install a continuous-flow hot water unit.",
    },
    invoice: {
      number: "INV-1855",
      status: "Paid",
      invoiceType: "Final",
      issueOffset: -16,
      dueOffset: -2,
      paidOffset: -2,
      amountExGst: 1800,
    },
    warranty: {
      number: "W-410",
      status: "Active",
      aftercareStage: "Not due",
      startOffset: -16,
    },
  },
  {
    id: "werribee-leak",
    business: "emoro",
    address: "200 Watton Street, Werribee VIC 3030",
    tenantName: "Owen Price",
    tenantPhone: "0400111211",
    tenantEmail: "owen.price@example.com",
    notionStatus: "Contacting Tenant 2",
    scan: "contacting_tenant",
    when: { kind: "offset", days: 9 },
    pmName: "Keystone Residential",
    pmEmail: "keys@keystone-residential.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: false,
    title: "Ceiling leak after rain",
    description: "Second text sent. Tenant has not confirmed a time yet.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "Alex at 198",
    neighbourContacted: "Left a note",
    neighbourOffset: 8,
    quote: null,
    invoice: null,
    warranty: null,
  },
  {
    id: "glen-basin",
    business: "emporo",
    address: "44 Springvale Road, Glen Waverley VIC 3150",
    tenantName: "Mei Zhang",
    tenantPhone: "0400111212",
    tenantEmail: "mei.zhang@example.com",
    notionStatus: "Mark as Job Finish",
    scan: "to_invoice",
    when: { kind: "offset", days: -8 },
    pmName: "Elm Property Management",
    pmEmail: "workorders@elm-property.example",
    contactState: "has_contact",
    priority: "Normal",
    rework: true,
    title: "Rework leaking basin waste",
    description: "Return visit to reseal the basin waste. Ready to invoice. Marked as rework.",
    closed: true,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2361",
      status: "Approved",
      issueOffset: -19,
      amountExGst: 300,
      note: "Call-back to reseal the waste. No extra charge beyond the call-out.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "reservoir-deck",
    business: "emoro",
    address: "88 Broadway, Reservoir VIC 3073",
    tenantName: "Unknown",
    tenantPhone: "",
    tenantEmail: "",
    notionStatus: "Quoting (Contacting Tenant)",
    scan: "contacting_tenant",
    when: { kind: "offset", days: 14 },
    pmName: "Westside Realty",
    pmEmail: "repairs@westside-realty.example",
    contactState: "contact_pending",
    priority: "",
    rework: false,
    title: "Quote for deck repairs",
    description: "Quote drafted. The tenant contact on the work order is still a placeholder.",
    closed: false,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2420",
      status: "Draft",
      issueOffset: -1,
      amountExGst: 4500,
      note: "Replace rotten deck boards and the step stringer. Two options still open.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "frankston-sewer",
    business: "emporo",
    address: "12 Wells Street, Frankston VIC 3199",
    tenantName: "Vacant",
    tenantPhone: "",
    tenantEmail: "",
    notionStatus: "In Progress (Collect Key)",
    scan: "in_progress",
    when: { kind: "offset", days: 4 },
    pmName: "Keystone Residential",
    pmEmail: "keys@keystone-residential.example",
    contactState: "vacant_key_pickup",
    priority: "High",
    rework: false,
    title: "Clear blocked sewer",
    description: "Vacant house. Keys still to collect from the agency on the way to site.",
    closed: false,
    keyPickup: true,
    keysReturned: false,
    keyEmailStatus: "Not sent",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2418",
      status: "Approved",
      issueOffset: -2,
      amountExGst: 600,
      note: "Jet the sewer and camera the line if it will not clear.",
    },
    invoice: null,
    warranty: null,
  },
  {
    id: "williamstown-roof",
    business: "emporo",
    address: "2 Nelson Place, Williamstown VIC 3016",
    tenantName: "Chris Daley",
    tenantPhone: "0400111215",
    tenantEmail: "chris.daley@example.com",
    notionStatus: "Invoicing",
    scan: "overdue",
    when: { kind: "offset", days: -45 },
    pmName: "Harbour Property Group",
    pmEmail: "jobs@harbour-property.example",
    contactState: "has_contact",
    priority: "High",
    rework: false,
    title: "Roof plumbing and flashing",
    description: "Flashing repaired after the storm. The invoice has been unpaid for several weeks.",
    closed: true,
    keyPickup: false,
    keysReturned: false,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2288",
      status: "Approved",
      issueOffset: -60,
      amountExGst: 4100,
      note: "Replace the valley flashing and two downpipes.",
    },
    invoice: {
      number: "INV-1792",
      status: "Overdue",
      invoiceType: "Final",
      issueOffset: -34,
      dueOffset: -20,
      paidOffset: null,
      amountExGst: 4100,
    },
    warranty: null,
  },
  {
    id: "hawthorn-kitchen",
    business: "emoro",
    address: "55 Glenferrie Road, Hawthorn VIC 3122",
    tenantName: "Anita Shah",
    tenantPhone: "0400111216",
    tenantEmail: "anita.shah@example.com",
    notionStatus: "Invoicing",
    scan: "paid",
    when: { kind: "offset", days: -40 },
    pmName: "Northline Property",
    pmEmail: "maintenance@northline-property.example",
    contactState: "has_contact",
    priority: "",
    rework: false,
    title: "Kitchen renovation progress claim",
    description: "Stage 1 joinery and plumbing rough-in is done. The stage invoice is paid.",
    closed: true,
    keyPickup: false,
    keysReturned: true,
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourOffset: null,
    quote: {
      number: "Q-2204",
      status: "Approved",
      issueOffset: -70,
      amountExGst: 12000,
      note: "Kitchen renovation. Stage 1 is the progress claim shown here.",
    },
    invoice: {
      number: "INV-1760",
      status: "Paid",
      invoiceType: "Stage 1",
      issueOffset: -36,
      dueOffset: -22,
      paidOffset: -22,
      amountExGst: 12000,
    },
    warranty: {
      number: "W-388",
      status: "Active",
      aftercareStage: "Not due",
      startOffset: -36,
    },
  },
];

const companyChip = new Set<JobChip>(["emoro", "emporo"]);

export function gstInc(exGst: number): number {
  return Math.round(exGst * 110) / 100;
}

export function formatAud(amount: number | null): string {
  if (amount == null || !Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(amount);
}

const shortMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longMonths = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function formatShortDate(iso: string): string {
  if (!isRealCalendarDate(iso)) return "—";
  const [year, month, day] = iso.split("-").map(Number);
  const weekday = new Intl.DateTimeFormat("en-AU", { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
  return `${weekday} ${day} ${shortMonths[month - 1]}`;
}

export function formatLongDate(iso: string): string {
  if (!iso) return "—";
  if (!isRealCalendarDate(iso)) return iso;
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${longMonths[month - 1]} ${year}`;
}

export function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

export function contactLabel(state: ContactState): string {
  if (state === "contact_pending") return "Contact pending";
  if (state === "vacant_key_pickup") return "Vacant, key pickup";
  return "Has a contact";
}

export function businessLabel(business: BusinessId): string {
  return business === "emoro" ? "Emoro" : "Emporo";
}

function mondayIndex(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return utcDay === 0 ? 6 : utcDay - 1;
}

export function weekRange(today: string): { start: string; end: string } {
  const start = addCalendarDays(today, -mondayIndex(today));
  return { start, end: addCalendarDays(start, 6) };
}

function dateOnWeekday(today: string, weekday: number): string {
  const start = weekRange(today).start;
  const preferred = addCalendarDays(start, weekday);
  if (preferred !== today) return preferred;
  for (let step = 1; step < 7; step += 1) {
    const candidate = addCalendarDays(start, (weekday + step) % 7);
    if (candidate !== today) return candidate;
  }
  return preferred;
}

function scheduledOn(when: When | null, today: string): string {
  if (!when) return "";
  if (when.kind === "today") return today;
  if (when.kind === "offset") return addCalendarDays(today, when.days);
  return dateOnWeekday(today, when.weekday);
}

function onDay(today: string, offset: number | null): string {
  if (offset == null) return "";
  return addCalendarDays(today, offset);
}

function materialize(seed: Seed, today: string): SampleJob {
  const scheduled = scheduledOn(seed.when, today);
  const quote = seed.quote
    ? {
        number: seed.quote.number,
        status: seed.quote.status,
        issueDate: onDay(today, seed.quote.issueOffset),
        amountExGst: seed.quote.amountExGst,
        note: seed.quote.note,
      }
    : null;
  const invoice = seed.invoice
    ? {
        number: seed.invoice.number,
        status: seed.invoice.status,
        invoiceType: seed.invoice.invoiceType,
        issueDate: onDay(today, seed.invoice.issueOffset),
        dueDate: onDay(today, seed.invoice.dueOffset),
        paidDate: onDay(today, seed.invoice.paidOffset),
        amountExGst: seed.invoice.amountExGst,
      }
    : null;
  const computed = seed.warranty ? aftercareDates(onDay(today, seed.warranty.startOffset)) : null;
  const warranty = seed.warranty
    ? {
        number: seed.warranty.number,
        status: seed.warranty.status,
        aftercareStage: seed.warranty.aftercareStage,
        startDate: onDay(today, seed.warranty.startOffset),
        reminderDate: computed?.reminder ?? "",
        dueDate: computed?.due ?? "",
        endDate: computed?.end ?? "",
      }
    : null;
  const amountEx = invoice?.amountExGst ?? quote?.amountExGst ?? null;
  return {
    id: seed.id,
    business: seed.business,
    address: seed.address,
    tenantName: seed.tenantName,
    tenantPhone: seed.tenantPhone,
    tenantEmail: seed.tenantEmail,
    notionStatus: seed.notionStatus,
    scan: seed.scan,
    scheduledOn: scheduled,
    pmName: seed.pmName,
    pmEmail: seed.pmEmail,
    amountIncGst: amountEx == null ? null : gstInc(amountEx),
    contactState: seed.contactState,
    priority: seed.priority,
    rework: seed.rework,
    title: seed.title,
    description: seed.description,
    completedOn: seed.closed ? scheduled : "",
    departedOn: seed.closed ? scheduled : "",
    keyPickupOn: seed.keyPickup ? scheduled : "",
    keysReturned: seed.keysReturned,
    keysReturnedOn: seed.keysReturned ? scheduled : "",
    keyEmailStatus: seed.keyEmailStatus,
    neighbourName: seed.neighbourName,
    neighbourContacted: seed.neighbourContacted,
    neighbourContactedOn: onDay(today, seed.neighbourOffset),
    quote,
    invoice,
    warranty,
  };
}

const scanRank: Record<ScanStatus, number> = {
  overdue: 0,
  to_invoice: 1,
  contacting_tenant: 2,
  scheduled: 3,
  in_progress: 4,
  invoiced: 5,
  paid: 6,
  bad_debt: 8,
  other: 7,
};

export function compareJobs(left: SampleJob, right: SampleJob): number {
  const leftHot = left.emergency ? 0 : 1;
  const rightHot = right.emergency ? 0 : 1;
  if (leftHot !== rightHot) return leftHot - rightHot;
  const urgency = scanRank[left.scan] - scanRank[right.scan];
  if (urgency !== 0) return urgency;
  const leftDate = left.scheduledOn || "9999-99-99";
  const rightDate = right.scheduledOn || "9999-99-99";
  if (leftDate !== rightDate) return leftDate < rightDate ? -1 : 1;
  return left.address.localeCompare(right.address, "en-AU");
}

export function sampleJobs(today: string): SampleJob[] {
  if (!isRealCalendarDate(today)) return [];
  return seeds.map((seed) => materialize(seed, today)).sort(compareJobs);
}

export function jobMatchesChip(job: SampleJob, chip: JobChip, today: string): boolean {
  const week = weekRange(today);
  switch (chip) {
    case "today":
      return job.scheduledOn === today;
    case "week":
      return Boolean(job.scheduledOn) && job.scheduledOn >= week.start && job.scheduledOn <= week.end;
    case "contacting":
      return job.scan === "contacting_tenant";
    case "to_invoice":
      return job.scan === "to_invoice";
    case "overdue":
      return job.scan === "overdue";
    case "contact_pending":
      return job.contactState === "contact_pending";
    case "key_pickup":
      return job.contactState === "vacant_key_pickup";
    case "emoro":
    case "emporo":
      return job.business === chip;
  }
}

export function filterJobs(jobs: readonly SampleJob[], chips: readonly JobChip[], today: string): SampleJob[] {
  const companies = chips.filter((chip) => companyChip.has(chip));
  const rest = chips.filter((chip) => !companyChip.has(chip));
  return jobs.filter((job) => {
    if (companies.length > 0 && !companies.some((chip) => job.business === chip)) return false;
    return rest.every((chip) => jobMatchesChip(job, chip, today));
  });
}

export function chipCount(jobs: readonly SampleJob[], chip: JobChip, today: string): number {
  return jobs.filter((job) => jobMatchesChip(job, chip, today)).length;
}
