type DeskTenantFields = { name: string; phone: string; email: string };

function sameDeskTenant(left: DeskTenantFields, right: DeskTenantFields): boolean {
  const phone = (value: string) => value.replace(/\D/g, "");
  return left.name.trim().toLowerCase() === right.name.trim().toLowerCase()
    && phone(left.phone) === phone(right.phone)
    && left.email.trim().toLowerCase() === right.email.trim().toLowerCase();
}

/** One row per person. A job_tenants copy of a linked tenant is not shown again. */
export function deskTenantsShown(contacts: readonly (DeskTenantFields & { role: string })[]): DeskTenantFields[] {
  const tenants: DeskTenantFields[] = [];
  for (const contact of contacts) {
    if (contact.role !== "tenant") continue;
    if (tenants.some((tenant) => sameDeskTenant(tenant, contact))) continue;
    tenants.push({ name: contact.name, phone: contact.phone, email: contact.email });
  }
  return tenants;
}

export { sameDeskTenant };
