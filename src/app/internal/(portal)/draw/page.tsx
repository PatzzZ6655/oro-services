import type { Metadata } from "next";
import { DrawStudio } from "@/components/draw/studio";
import { requireUser } from "@/lib/auth/current";

export const metadata: Metadata = { title: "Drawings" };

export default async function Page() {
  const user = await requireUser();
  return <DrawStudio drawnBy={user.name || user.email} />;
}
