import Link from "next/link";

const links = [
  { href: "/jobs/list", label: "Jobs", id: "jobs" },
  { href: "/jobs/workbench", label: "Workbench", id: "workbench" },
  { href: "/jobs/sweep", label: "Sweep", id: "sweep" },
  { href: "/jobs/quotes", label: "Quotes", id: "quotes" },
  { href: "/jobs/invoices", label: "Tax Invoices", id: "invoices" },
  { href: "/jobs/invoices/editor", label: "Invoice editor", id: "editor" },
  { href: "/jobs/reports/plumbing", label: "Plumbing reports", id: "reports" },
  { href: "/jobs/calendar", label: "Calendar", id: "calendar" },
  { href: "/jobs/contacts", label: "Contact preview", id: "contacts" },
  { href: "/jobs/library", label: "Notes library", id: "library" },
] as const;

export function DeskNav({ current }: { current: "jobs" | "workbench" | "sweep" | "quotes" | "invoices" | "editor" | "reports" | "calendar" | "contacts" | "library" }) {
  return (
    <nav className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Desktop lists">
      {links.map((link, index) => {
        const on = current === link.id;
        return (
          <span key={link.href} className="inline-flex items-center gap-3">
            {index > 0 ? <span aria-hidden="true" className="text-slate-300">·</span> : null}
            <Link href={link.href} aria-current={on ? "page" : undefined} className={`text-sm font-semibold underline ${on ? "text-black" : "text-slate-600"}`}>
              {link.label}
            </Link>
          </span>
        );
      })}
    </nav>
  );
}
