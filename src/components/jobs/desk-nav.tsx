import Link from "next/link";

const links = [
  { href: "/jobs", label: "Today", id: "today", group: "main" },
  { href: "/jobs/workbench", label: "Workbench", id: "workbench", group: "main" },
  { href: "/jobs/list", label: "Jobs list", id: "jobs", group: "main" },
  { href: "/jobs/calendar", label: "Calendar", id: "calendar", group: "main" },
  { href: "/jobs/quotes", label: "Quotes", id: "quotes", group: "documents" },
  { href: "/jobs/invoices", label: "Tax Invoices", id: "invoices", group: "documents" },
  { href: "/jobs/invoices/editor", label: "Invoice editor", id: "editor", group: "documents" },
  { href: "/jobs/reports/plumbing", label: "Plumbing reports", id: "reports", group: "more" },
  { href: "/jobs/sweep", label: "Sweep", id: "sweep", group: "more" },
  { href: "/jobs/library", label: "Notes library", id: "library", group: "more" },
] as const;

type DeskLocation = (typeof links)[number]["id"];

export function DeskNav({ current }: { current: DeskLocation }) {
  function navLink(link: (typeof links)[number], menu = false) {
    const on = current === link.id;
    return <Link key={link.href} href={link.href} aria-current={on ? "page" : undefined}
      className={`inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 ${menu ? "w-full" : ""} ${on ? "bg-black text-white" : "text-neutral-700 hover:bg-neutral-100 active:bg-neutral-100"}`}>
      {link.label}
    </Link>;
  }
  const menus = [{id:"documents",label:"Documents"},{id:"more",label:"More"}] as const;
  return (
    <nav className="flex flex-wrap items-center gap-1" aria-label="Desktop lists">
      {links.filter(link => link.group === "main").map(link => navLink(link))}
      {menus.map(menu => {
        const items = links.filter(link => link.group === menu.id);
        const on = items.some(link => link.id === current);
        return <details className="relative" key={menu.id}>
          <summary className={`min-h-11 cursor-pointer rounded-lg px-3 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 ${on ? "bg-black text-white" : "text-neutral-700 hover:bg-neutral-100"}`}>{menu.label}</summary>
          <div className="mt-1 flex w-48 flex-col rounded-xl border border-neutral-200 bg-white p-1 min-[1100px]:absolute min-[1100px]:right-0 min-[1100px]:top-full min-[1100px]:z-40 min-[1100px]:shadow-lg">{items.map(link => navLink(link,true))}</div>
        </details>;
      })}
    </nav>
  );
}
