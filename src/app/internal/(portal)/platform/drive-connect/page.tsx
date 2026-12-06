import Link from "next/link";
import { requireUser } from "@/lib/auth/current";
import { driveConnectAllowed, driveFullClient, driveRedirectUri, driveTokenSecret } from "@/lib/platform/drive/consent";
import { driveFullScope } from "@/lib/platform/drive/quote-pdf";
import { driveIsConnected } from "@/lib/platform/drive/token";

export const metadata = { title: "Quote Drive" };

export default async function Page({ searchParams }: { searchParams: Promise<{ drive?: string }> }) {
  const user = await requireUser();
  const notice = (await searchParams).drive ?? "";
  const owner = driveConnectAllowed(user.email);
  const client = driveFullClient();
  const ready = Boolean(client.clientId && client.clientSecret && driveTokenSecret());
  const connected = ready && (await driveIsConnected().catch(() => false));
  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <p className="text-sm">
        <Link href="/internal" className="font-semibold text-brand-navy underline">Staff portal</Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">Quote Drive</h1>
      <p className="mt-3 text-sm text-slate-700">This connection is only for replacing a TEST quote PDF in the existing Recently folders. It is separate from staff login.</p>
      <p className="mt-3 text-sm">{connected ? "Drive is connected." : "Drive is not connected. Update will refresh the quote amounts and will not replace the PDF."}</p>
      {notice === "connected" ? <p className="mt-3 text-sm">Connected. The refresh token is stored encrypted and is not shown.</p> : null}
      {notice === "setup" ? <p className="mt-3 text-sm">Set DRIVE_FULL_CLIENT_ID, DRIVE_FULL_CLIENT_SECRET, and INTERNAL_SESSION_SECRET first.</p> : null}
      {notice === "denied" || notice === "failed" || notice === "state" ? <p className="mt-3 text-sm">Drive was not connected.</p> : null}
      {owner && ready ? <p className="mt-4"><a className="font-semibold text-brand-navy underline" href="/internal/platform/drive-connect/start">{connected ? "Connect again" : "Connect Drive"}</a></p> : null}
      <section className="mt-6 text-sm text-slate-700">
        <h2 className="font-semibold text-brand-navy">Google Cloud Console</h2>
        <p className="mt-2">Create a new OAuth client. Do not reuse the jobs login client, and do not create a service account key.</p>
        <ul className="mt-2 list-disc pl-5">
          <li>Application type: Web application.</li>
          <li>Name: ORO quote PDF.</li>
          <li>Authorised redirect URI: {driveRedirectUri("https://www.orosvc.com")}</li>
          <li>Consent screen stays in Testing. Add pat.z@orosvc.com as a test user.</li>
          <li>Scope the app will request: {driveFullScope}</li>
          <li>Put the client id in DRIVE_FULL_CLIENT_ID and the client secret in DRIVE_FULL_CLIENT_SECRET.</li>
        </ul>
      </section>
    </div>
  );
}
