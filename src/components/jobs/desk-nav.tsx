import Link from "next/link";

const links = [
  { href: "/jobs/list", label: "Jobs" },
  { href: "/jobs/quotes", label: "Quotes" },
  { href: "/jobs/invoices", label: "Tax Invoices" },
] as const;

export function DeskNav({ current }: { current: "jobs" | "quotes" | "invoices" }) {
  return (
    <nav className="flex flex-wrap items-center gap-3" aria-label="Desktop lists">
      {links.map((link) => {
        const on = (current === "jobs" && link.href === "/jobs/list") || (current === "quotes" && link.href === "/jobs/quotes") || (current === "invoices" && link.href === "/jobs/invoices");
        return (
          <Link key={link.href} href={link.href} aria-current={on ? "page" : undefined} className={`text-sm font-semibold underline ${on ? "text-black" : "text-slate-600"}`}>
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
