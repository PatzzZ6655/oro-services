import Link from "next/link";

const links = [
  { href: "/jobs/list", label: "Jobs" },
  { href: "/jobs/quotes", label: "Quotes" },
  { href: "/jobs/invoices", label: "Tax Invoices" },
] as const;

export function DeskNav({ current }: { current: "jobs" | "quotes" | "invoices" }) {
  return (
    <nav className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Desktop lists">
      {links.map((link, index) => {
        const on = (current === "jobs" && link.href === "/jobs/list") || (current === "quotes" && link.href === "/jobs/quotes") || (current === "invoices" && link.href === "/jobs/invoices");
        return (
          <span key={link.href} className="inline-flex items-center gap-3">
            {index > 0 ? <span aria-hidden="true" className="text-slate-300">·</span> : null}
            <Link href={link.href} aria-current={on ? "page" : undefined} className={`text-sm font-semibold underline ${on ? "text-black" : "text-slate-600"}`}>
              {link.label}
            </Link>
          </span>
        );
      })}
      <span aria-hidden="true" className="text-slate-300">·</span>
      <Link href="/jobs/contacts" className="text-sm font-semibold text-slate-600 underline">Contact preview</Link>
      <span aria-hidden="true" className="text-slate-300">·</span>
      <Link href="/jobs/library" className="text-sm font-semibold text-slate-600 underline">Notes library</Link>
    </nav>
  );
}
