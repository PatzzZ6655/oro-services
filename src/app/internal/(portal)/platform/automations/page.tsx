import type { Metadata } from "next";
import { AutomationsScreen } from "@/components/platform/automations";
import { requireUser } from "@/lib/auth/current";

export const metadata: Metadata = { title: "Shadow automations" };

export default async function Page() {
  await requireUser();
  return <AutomationsScreen />;
}
