import type { Metadata } from "next";
import { DrawingLibrary } from "@/components/draw/library";
import { requireUser } from "@/lib/auth/current";

export const metadata: Metadata = { title: "My drawings" };

export default async function Page() {
  const user = await requireUser();
  return <DrawingLibrary drawnBy={user.name || user.email} />;
}
