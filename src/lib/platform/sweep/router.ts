import { redactSensitiveText, redactedEvidenceSummary, isSensitiveDocument, normalizeSweepText } from "@/lib/platform/sweep/redact";
import type {
  BoxPersonalFolder,
  CompanyFolder,
  SweepConfidence,
  SweepDestination,
  SweepRouteInput,
  SweepRouteResult,
} from "@/lib/platform/sweep/types";

const certIvPattern =
  /\b(BSBESB407|BSBPMG422|CPCSUS4002|CPCCBC40(?:0[1-9]|[1-4]\d|5[0-3]))\b/i;
const bpcPattern = /\b(bpc|domestic\s+builder(?:\s+exam)?|building\s+practitioner)\b/i;
const jobNumberPattern = /\b((?:EMB|EMP)[-_ ]?[A-Z]?[-_ ]?\d{3,}[A-Z0-9-]*)\b/i;
const workOrderPattern = /\b(?:work\s*order|w\/o|quote|tax\s*invoice|invoice|plumbing\s+report|site\s+photo)\b/i;
const vehiclePlatePattern = /\b([0-9][A-Z]{2}[0-9][A-Z]{2})\b/i;
const vehicleRecordPattern = /\b(vehicle|rego|service[\s_-]+record)\b/i;
const expiredPattern = /\b(expired|expiry|archive)\b/i;
const personalIdentityPattern =
  /\b(passport|visa|citizenship|driver'?s?[\s_-]*licen[cs]e|birth\s+certificate|identity)\b/i;
const healthPattern = /\b(medicare|health\s+insurance|private\s+health|medical\s+record)\b/i;
const taxPattern = /\b(tfn|tax\s*file|personal\s+tax|super(?:annuation)?|smsf|payroll)\b/i;
const educationCareerPattern = /\b(degree|transcript|resume|curriculum\s+vitae|\bcv\b|career)\b/i;
const investmentPattern = /\b(bank\s+statement|brokerage|investment|share\s+portfolio|personal\s+finance)\b/i;
const lifePattern = /\b(travel|warranty|itinerary|boarding\s+pass|life\s+insurance)\b/i;
const emoroPattern = /\b(emoro(?:\s+building)?|info\.emoro@)\b/i;
const emporoPattern = /\b(emporo(?:\s+plumbing)?|info\.emporo@)\b/i;
const companyDocPattern =
  /\b(company[\s_-]+registration|asic|abn|trade\s*mark|plumbing\s+licence|builder\s+licence|public\s+liability|contract\s+template|company\s+vehicle|rego|registration\s+certificate)\b/i;
const personalOwnerPattern = /\b(personal|private|pat(?:'s)?\s+personal)\b/i;

function haystack(input: SweepRouteInput): string {
  return [
    input.filename,
    input.mimeType ?? "",
    input.sourceAccount ?? "",
    input.subject ?? "",
    input.snippet ?? "",
    input.folderPath ?? "",
    input.from ?? "",
    input.textHint ?? "",
  ].join(" ");
}

function destinationLabel(destination: SweepDestination): string {
  if (destination === "box_personal") return "Box Personal";
  if (destination === "dropbox_emoro") return "Dropbox Emoro";
  if (destination === "dropbox_emporo") return "Dropbox Emporo";
  if (destination === "onedrive_study") return "OneDrive Study";
  if (destination === "platform_job") return "Platform Job";
  return "Manual Review";
}

function boxPath(folder: BoxPersonalFolder, archive = false): string {
  return archive ? `${folder}/Archive` : folder;
}

function companyPath(company: "emoro" | "emporo", folder: CompanyFolder): string {
  const root = company === "emoro" ? "/Emoro Building" : "/Emporo Plumbing";
  return `${root}/${folder}`;
}

function sensitiveFor(text: string): boolean {
  return isSensitiveDocument(text)
    || personalIdentityPattern.test(text)
    || healthPattern.test(text)
    || /\b(tfn|tax\s*file|smsf|bank\s+statement|payroll)\b/i.test(text);
}

function finish(result: Omit<SweepRouteResult, "recommendDelete" | "evidenceSummary"> & { kind: string; extra?: string }): SweepRouteResult {
  const evidenceSummary = redactedEvidenceSummary({
    kind: result.kind,
    destinationLabel: destinationLabel(result.suggestedDestination),
    folderPath: result.suggestedFolderPath,
    extra: result.extra,
  });
  return {
    suggestedDestination: result.suggestedDestination,
    suggestedFolderPath: result.suggestedFolderPath,
    confidence: result.confidence,
    sensitiveRequiresManual: result.sensitiveRequiresManual,
    evidenceSummary: redactSensitiveText(evidenceSummary),
    scope: result.scope,
    docType: result.docType,
    businessRef: result.businessRef,
    recommendDelete: false,
  };
}

function companyFromText(text: string): "emoro" | "emporo" | "both" | "none" {
  const emoro = emoroPattern.test(text);
  const emporo = emporoPattern.test(text);
  if (emoro && emporo) return "both";
  if (emoro) return "emoro";
  if (emporo) return "emporo";
  return "none";
}

function companyFolderFor(text: string, owner: "emoro" | "emporo", vehicle: boolean): CompanyFolder | null {
  // There is no verified general Vehicles folder. Vehicle documents without a
  // clear existing category must be reviewed rather than inventing a folder.
  if (/\b(insurance|policy|public\s+liability)\b/i.test(text)) return "04_Insurance";
  if (/\b(bank|tax|bas|payroll|ato|superannuation)\b/i.test(text)) return "05_Banking_Tax_Super";
  if (vehicle) return null;
  if (/\b(contract|template)\b/i.test(text)) return "06_Contracts_Templates";
  if (/\b(trade\s*mark|intellectual\s+property)\b/i.test(text)) return "02_Trademarks_IP";
  if (/\b(licence|license|certificate)\b/i.test(text) && !/\b(registration|asic|abn)\b/i.test(text)) return "03_Licences_Certificates";
  if (/\b(engineering|drawing|specification|ncc|trade\s+reference)\b/i.test(text)) {
    if (owner === "emoro" && !/\btrade\s+reference\b/i.test(text)) return "07_Projects_Drawings";
    if (owner === "emporo" && /\btrade\s+reference\b/i.test(text)) return "07_Trade_References";
    return null;
  }
  if (/\b(company[\s_-]+registration|asic|abn)\b/i.test(text)) return "01_Company_Registration";
  return null;
}

function personalFolderFor(text: string): { folder: BoxPersonalFolder; archive: boolean; docType: string } {
  const expired = expiredPattern.test(text);
  if (personalIdentityPattern.test(text)) {
    return { folder: "01_Identity_Visa_Citizenship", archive: expired, docType: expired ? "expired_identity" : "identity" };
  }
  if (healthPattern.test(text)) return { folder: "02_Health_Insurance", archive: false, docType: "health" };
  if (taxPattern.test(text)) return { folder: "03_Tax_Super_SMSF", archive: false, docType: "tax_super_smsf" };
  if (educationCareerPattern.test(text)) return { folder: "04_Education_Career", archive: false, docType: "education_career" };
  if (investmentPattern.test(text)) return { folder: "05_Investment_Finance", archive: false, docType: "investment_finance" };
  return { folder: "06_Life_Travel_Warranty", archive: false, docType: "life_travel_warranty" };
}

function extractBusinessRef(text: string, fallback: string): string {
  const plate = vehiclePlatePattern.exec(text);
  if (plate?.[1]) return plate[1].toUpperCase();
  const unit = certIvPattern.exec(text);
  if (unit?.[1]) return unit[1].toUpperCase();
  const job = jobNumberPattern.exec(text);
  if (job?.[1]) return job[1].replace(/\s+/g, "").toUpperCase();
  const stem = fallback.replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-|-$/g, "");
  return stem.slice(0, 80) || "unspecified";
}

function looksPersonal(text: string): boolean {
  return personalIdentityPattern.test(text)
    || healthPattern.test(text)
    || taxPattern.test(text)
    || investmentPattern.test(text)
    || lifePattern.test(text)
    || personalOwnerPattern.test(text)
    || (educationCareerPattern.test(text) && !certIvPattern.test(text) && !bpcPattern.test(text));
}

function looksCompany(text: string): boolean {
  return companyDocPattern.test(text)
    || vehiclePlatePattern.test(text)
    || emoroPattern.test(text)
    || emporoPattern.test(text);
}

function looksStudy(text: string): boolean {
  return certIvPattern.test(text) || bpcPattern.test(text);
}

function looksJob(text: string): boolean {
  return jobNumberPattern.test(text) || workOrderPattern.test(text) || /\bsite\s+photo/i.test(text);
}

/**
 * Fixed filing policy. Personal documents never route to Dropbox company.
 * Company documents never route to Box personal. Ambiguous ownership is manual_review.
 * Expired identity documents go to Archive. Deletion is never recommended.
 */
export function routeSweepDocument(input: SweepRouteInput): SweepRouteResult {
  const raw = haystack(input);
  const text = normalizeSweepText(raw);
  const sensitive = sensitiveFor(text);
  const personal = looksPersonal(text);
  const company = looksCompany(text);
  const study = looksStudy(text);
  const job = looksJob(text);
  const plateMatch = vehiclePlatePattern.exec(text);
  const plate = plateMatch?.[1]?.toUpperCase() ?? "";
  const companyOwner = companyFromText(text);
  const explicitOwner = companyFromText(normalizeSweepText([input.filename, input.subject, input.snippet, input.textHint].filter(Boolean).join(" ")));
  const vehicle = Boolean(plate) || vehicleRecordPattern.test(text);
  const businessRef = extractBusinessRef(raw, input.filename);
  if (job && sensitive) {
    return finish({ suggestedDestination: "manual_review", suggestedFolderPath: "", confidence: "low", sensitiveRequiresManual: true, scope: "unknown", docType: "sensitive_job_conflict", businessRef: "sensitive-review", kind: "Sensitive file and job reference need confirmation" });
  }

  if ((personal && company) || companyOwner === "both" || (study && (personal || company || job) && !certIvPattern.test(text) && !bpcPattern.test(text))) {
    return finish({
      suggestedDestination: "manual_review",
      suggestedFolderPath: "",
      confidence: "low",
      sensitiveRequiresManual: sensitive || personal,
      scope: "unknown",
      docType: "ambiguous",
      businessRef,
      kind: "Ambiguous ownership",
      extra: "Personal, company, study, or job signals conflict",
    });
  }

  if (job && !personal && !study && !companyDocPattern.test(text) && !vehicle) {
    const jobRef = jobNumberPattern.exec(raw)?.[1]?.replace(/\s+/g, "").replace(/-+$/, "").toUpperCase();
    if (!jobRef || (companyOwner === "emoro" && jobRef.startsWith("EMP")) || (companyOwner === "emporo" && jobRef.startsWith("EMB"))) {
      return finish({ suggestedDestination: "manual_review", suggestedFolderPath: "", confidence: "low", sensitiveRequiresManual: sensitive, scope: "unknown", docType: "ambiguous_job", businessRef, kind: "Job reference needs confirmation" });
    }
    return finish({
      suggestedDestination: "platform_job",
      suggestedFolderPath: jobRef ? `Google Drive/ORO Jobs/${jobRef}` : "Google Drive/ORO Jobs",
      confidence: jobNumberPattern.test(text) ? "high" : "medium",
      sensitiveRequiresManual: sensitive,
      scope: "job",
      docType: /\binvoice\b/i.test(text) ? "invoice" : /\bquote\b/i.test(text) ? "quote" : /\breport\b/i.test(text) ? "plumbing_report" : "job_file",
      businessRef: jobRef,
      kind: "Live job file",
    });
  }

  if (vehicle || (company && !personal && !study && !job)) {
    if (explicitOwner !== "emoro" && explicitOwner !== "emporo" || (companyOwner !== explicitOwner)) {
      return finish({ suggestedDestination: "manual_review", suggestedFolderPath: "", confidence: "low", sensitiveRequiresManual: sensitive, scope: "unknown", docType: vehicle ? "vehicle" : "company_unspecified", businessRef, kind: "Company ownership needs confirmation" });
    }
    const owner = explicitOwner;
    const folder = companyFolderFor(text, owner, vehicle);
    if (!folder) {
      return finish({ suggestedDestination: "manual_review", suggestedFolderPath: "", confidence: "low", sensitiveRequiresManual: sensitive, scope: owner, docType: vehicle ? "vehicle" : "company_record", businessRef, kind: "Existing company folder needs confirmation" });
    }
    const destination: SweepDestination = owner === "emoro" ? "dropbox_emoro" : "dropbox_emporo";
    return finish({ suggestedDestination: destination, suggestedFolderPath: companyPath(owner, folder), confidence: "high", sensitiveRequiresManual: sensitive, scope: owner, docType: vehicle ? "vehicle" : "company_record", businessRef, kind: "Company record" });
  }

  if (study && !personal && !company) {
    const unit = certIvPattern.exec(text)?.[1]?.toUpperCase() ?? (bpcPattern.test(text) ? "BPC_Domestic_Builder" : "study");
    return finish({
      suggestedDestination: "onedrive_study",
      suggestedFolderPath: unit.startsWith("BPC") ? "BPC_Domestic_Builder" : `Cert_IV/${unit}`,
      confidence: "high",
      sensitiveRequiresManual: false,
      scope: "study",
      docType: unit.startsWith("BPC") ? "bpc_exam" : "cert_iv_unit",
      businessRef: unit,
      kind: unit.startsWith("BPC") ? "BPC Domestic Builder exam material" : `Cert IV unit ${unit}`,
    });
  }

  if (personal && !company && !study && !job) {
    const folder = personalFolderFor(text);
    const confidence: SweepConfidence = personalIdentityPattern.test(text) || healthPattern.test(text) || taxPattern.test(text)
      ? "high"
      : "medium";
    return finish({
      suggestedDestination: "box_personal",
      suggestedFolderPath: boxPath(folder.folder, folder.archive),
      confidence,
      sensitiveRequiresManual: sensitive || folder.folder === "01_Identity_Visa_Citizenship" || folder.folder === "02_Health_Insurance" || folder.folder === "03_Tax_Super_SMSF" || folder.folder === "05_Investment_Finance",
      scope: "personal",
      docType: folder.docType,
      businessRef,
      kind: folder.archive ? "Expired personal identity document" : "Personal record",
      extra: folder.archive ? "Keep in Archive. Deletion is never recommended" : undefined,
    });
  }

  return finish({
    suggestedDestination: "manual_review",
    suggestedFolderPath: "",
    confidence: "low",
    sensitiveRequiresManual: sensitive,
    scope: "unknown",
    docType: "ambiguous",
    businessRef,
    kind: "Ambiguous ownership",
    extra: "Not enough hard evidence for a fixed destination",
  });
}

export function businessKeyFor(route: SweepRouteResult): string {
  return `${route.scope}:${route.docType}:${route.businessRef}`;
}

export function sourceKeyFor(account: string, sourceType: string, externalId: string): string {
  return `${account}:${sourceType}:${externalId}`;
}
