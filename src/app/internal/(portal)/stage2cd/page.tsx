import { requireUser } from "@/lib/auth/current";
import { staffRole } from "@/lib/auth/session";
import { PortalFrame } from "@/components/internal/portal-frame";
import { Stage2cdOwnerFlow } from "@/components/internal/stage2cd-owner-flow";

export const maxDuration = 60;

export default async function Page() {
  const user = await requireUser();
  if (staffRole(user.email) !== "owner") {
    return (
      <PortalFrame email={user.email} name={user.name}>
        <h1 className="text-2xl font-semibold text-brand-navy">Stage 2C+D</h1>
        <p className="mt-3 text-sm text-slate-600">This page is limited to the owner.</p>
      </PortalFrame>
    );
  }
  return (
    <PortalFrame email={user.email} name={user.name} wide>
      <h1 className="text-2xl font-semibold text-brand-navy">Stage 2C+D owner flow</h1>
      <p className="mt-2 text-sm text-slate-600">UNAPPROVED until the matching card is signed. Recipient stays zhuyubskl@gmail.com.</p>
      <Stage2cdOwnerFlow />
    </PortalFrame>
  );
}
