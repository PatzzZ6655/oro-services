import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/current";
import { voidVoucher } from "@/lib/platform/vouchers/run";

export async function POST(request: Request) {
  await requireUser();
  const form = await request.formData();
  const code = typeof form.get("code") === "string" ? form.get("code") as string : "";
  await voidVoucher(code);
  redirect("/internal/platform/vouchers");
}
