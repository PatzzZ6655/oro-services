import type { Metadata } from "next";
import { DrawStudio } from "@/components/draw/studio";
import { requireUser } from "@/lib/auth/current";
import { isDrawingId } from "@/lib/draw/store";
import { notFound } from "next/navigation";

export const metadata: Metadata = { title: "Drawing" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  if (!isDrawingId(id)) notFound();
  return <DrawStudio drawingId={id} drawnBy={user.name || user.email} />;
}
