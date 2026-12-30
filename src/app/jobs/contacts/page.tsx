import { redirect } from "next/navigation";

// Old bookmarks remain useful. The job list enforces its normal login gate.
export default function Page() {
  redirect("/jobs/list");
}
