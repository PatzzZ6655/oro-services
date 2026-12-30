import { landlordChaseSms } from "@/lib/job-status/copy";
import { testChasePhone } from "@/lib/job-status/chase-shared";

export const landlordStartStatus = "Contacting Tenant 0";

const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"] as const;

export type LandlordPhoto = { mimeType: (typeof imageTypes)[number]; data: string };

const photoLimit = 1_500_000;

export function landlordPhoto(mimeType: string, data: string): LandlordPhoto | null {
  if (!imageTypes.includes(mimeType as LandlordPhoto["mimeType"])) return null;
  const body = data.trim();
  if (!body || body.length > photoLimit) return null;
  return { mimeType: mimeType as LandlordPhoto["mimeType"], data: body };
}

export type LandlordStart = {
  ok: true;
  name: string;
  phone: string;
  email: string;
  status: typeof landlordStartStatus;
  sms: string;
  sends: false;
  writesNotion: false;
  photo: { text: string; params: unknown[] } | null;
  chase: { text: string; params: unknown[] };
};

/** Checks the fields and builds an insert for the photo. Existing files are not deleted. */
export function planLandlordStart(input: {
  chaseId: string;
  jobId: string;
  name: string;
  phone: string;
  email: string;
  brand: string;
  address: string;
  agency?: string;
  photoId?: string;
  photo?: { mimeType: string; data: string } | null;
}): LandlordStart | { ok: false; message: string } {
  const name = input.name.replace(/\s+/g, " ").trim();
  const phone = input.phone.replace(/\s+/g, " ").trim();
  const email = input.email.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, message: "Enter the landlord's name." };
  if (!phone) return { ok: false, message: "Enter the landlord's phone." };
  const photo = input.photo?.data ? landlordPhoto(input.photo.mimeType, input.photo.data) : null;
  if (input.photo?.data && !photo) return { ok: false, message: "That photo could not be stored." };
  const sms = landlordChaseSms(1, { name, brand: input.brand, address: input.address, agency: input.agency });
  return {
    ok: true,
    name,
    phone,
    email,
    status: landlordStartStatus,
    sms,
    sends: false,
    writesNotion: false,
    photo: photo
      ? {
        text: `INSERT INTO platform.job_files (id, job_id, kind, mime_type, body) VALUES ($1, $2, 'landlord-card', $3, $4)`,
        params: [input.photoId || "photo", input.jobId, photo.mimeType, photo.data],
      }
      : null,
    chase: {
      text: `UPDATE platform.tenant_chases
        SET flow = 'landlord', step = 0, phone = $2, tenant_name = $3, party_email = $4,
            next_status = $5, intended_status = $5, stopped_at = NULL
        WHERE id = $1 AND job_id = $6`,
      params: [input.chaseId, phone, name, email, landlordStartStatus, input.jobId],
    },
  };
}

export const landlordTestPhone = testChasePhone;
