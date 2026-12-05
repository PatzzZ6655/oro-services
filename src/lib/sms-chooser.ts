export type SmsChooserFields = {
  jobId?: string;
  status: string;
  vacant: boolean;
  name: string;
  pmName: string;
  brand: string;
  agency: string;
  address: string;
  tenantPhone: string;
  pmPhone: string;
};

/**
 * Slack and OpenClaw open Messages from these links. Nothing is sent.
 *
 * Status link (no Notion lookup):
 * https://www.orosvc.com/sms?status=In%20Progress&name=Sam&addr=12%20Test%20Street&brand=Emoro%20Building&to=0430016655&pm=Alex&pmto=0391234567&vacant=0&agency=Alex
 *
 * Job link (one Notion page, read only):
 * https://www.orosvc.com/sms?job=<notion page id>
 *
 * Both stay on /sms and open /sms/choose with the same query.
 * `to` is the tenant number. `pmto` is the property manager number.
 * `vacant=1` means Vacant Collect Keys is checked.
 * A link that only has `to` and `body` still opens Messages straight away.
 */
export function isSmsChooserUrl(url: URL): boolean {
  const params = url.searchParams;
  return params.has("job") || params.has("status") || params.has("addr") || params.has("address");
}

function one(params: URLSearchParams, key: string, max: number): string {
  return (params.get(key) ?? "").replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, max);
}

export function smsChooserFromParams(params: URLSearchParams): SmsChooserFields {
  const pmName = one(params, "pm", 80);
  const vacant = params.get("vacant");
  return {
    status: one(params, "status", 80),
    vacant: vacant === "1" || vacant === "true",
    name: one(params, "name", 80),
    pmName,
    brand: one(params, "brand", 40),
    agency: one(params, "agency", 80) || pmName,
    address: one(params, "addr", 200) || one(params, "address", 200),
    tenantPhone: one(params, "to", 22),
    pmPhone: one(params, "pmto", 22),
  };
}

export function smsPickToChooser(job: {
  status: string;
  vacant: boolean;
  tenantName: string;
  pmName: string;
  brand: string;
  address: string;
  tenantPhone: string;
  pmPhone: string;
}): SmsChooserFields {
  return {
    status: job.status,
    vacant: job.vacant,
    name: job.tenantName,
    pmName: job.pmName,
    brand: job.brand,
    agency: job.pmName,
    address: job.address,
    tenantPhone: job.tenantPhone,
    pmPhone: job.pmPhone,
  };
}
