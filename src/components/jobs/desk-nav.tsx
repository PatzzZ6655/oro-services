import Link from "next/link";
import type { ReactNode } from "react";
import { CalendarDays, ClipboardCheck, Clock3, FileText, LayoutList, MoreHorizontal, type LucideIcon } from "lucide-react";

const links = [
  { href: "/jobs", label: "Today", id: "today", group: "main", icon: Clock3 },
  { href: "/jobs/list", label: "Jobs", id: "jobs", group: "main", icon: LayoutList },
  { href: "/jobs/workbench?tab=review", label: "Review", id: "review", group: "main", icon: ClipboardCheck },
  { href: "/jobs/calendar", label: "Calendar", id: "calendar", group: "main", icon: CalendarDays },
  { href: "/jobs/quotes", label: "Quotes", id: "quotes", group: "documents", icon: FileText },
  { href: "/jobs/invoices", label: "Tax invoices", id: "invoices", group: "documents", icon: FileText },
  { href: "/jobs/workbench", label: "Workbench tracker", id: "workbench", group: "more", icon: LayoutList },
  { href: "/jobs/invoices/editor", label: "Invoice editor", id: "editor", group: "more", icon: FileText },
  { href: "/jobs/reports/plumbing", label: "Plumbing reports", id: "reports", group: "more", icon: FileText },
  { href: "/jobs/sweep", label: "Sweep", id: "sweep", group: "more", icon: ClipboardCheck },
  { href: "/jobs/library", label: "Notes library", id: "library", group: "more", icon: FileText },
  { href: "/internal?legacy=1", label: "Legacy staff tools", id: "legacy-staff", group: "more", icon: MoreHorizontal },
] as const;

type DeskLocation = (typeof links)[number]["id"];
type DeskLink = (typeof links)[number];

/** Retains the inline navigation for specialised full-screen workflows until they migrate. */
export function DeskNav({ current }: { current: DeskLocation }) {
  function navLink(link: DeskLink, menu = false) {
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

function NavIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.75} />;
}

/** A single semantic navigation tree: adapts from bottom nav to compact/full desktop rail. */
export function WorkspaceFrame({ current, children }: { current: DeskLocation; children: ReactNode }) {
  function navLink(link: DeskLink, menu = false) {
    const on = current === link.id;
    return <Link
      key={link.href}
      href={link.href}
      prefetch={false}
      aria-current={on ? "page" : undefined}
      aria-label={link.label}
      title={link.label}
      className={`oro-workspace-link ${menu ? "oro-workspace-menu-link" : ""} ${on ? "oro-workspace-link-current" : ""}`}
    >
      <NavIcon icon={link.icon} />
      <span className="oro-workspace-link-label">{link.label}</span>
    </Link>;
  }
  const documents = links.filter(link => link.group === "documents");
  const secondary = links.filter(link => link.group === "more");
  const moreCurrent = secondary.some(link => link.id === current);
  const documentCurrent = documents.some(link => link.id === current);
  return (
    <div className="oro-workspace">
      <nav className="oro-workspace-rail" aria-label="ORO workspace">
        <div className="oro-workspace-brand" aria-label="ORO Workspace">
          <span className="text-xl font-bold tracking-tight">ORO</span>
          <span className="oro-workspace-brand-label text-xs font-semibold text-neutral-600">Workspace</span>
        </div>
        <div className="oro-workspace-main-links">
          {links.filter(link => link.group === "main").map(link => navLink(link))}
        </div>
        <div className="oro-workspace-documents">
          <p className="oro-workspace-section-label">Documents</p>
          {documents.map(link => navLink(link))}
        </div>
        <details className="oro-workspace-more">
          <summary aria-label="More tools" title="More tools" className={`oro-workspace-link ${moreCurrent ? "oro-workspace-link-current" : documentCurrent ? "oro-workspace-link-mobile-current" : ""}`}>
            <NavIcon icon={MoreHorizontal} />
            <span className="oro-workspace-link-label">More</span>
          </summary>
          <div className="oro-workspace-menu">
            <p className="oro-workspace-menu-title">More tools</p>
            <div className="oro-workspace-mobile-documents">
              {documents.map(link => navLink(link,true))}
            </div>
            {secondary.map(link => navLink(link,true))}
          </div>
        </details>
        <p className="oro-workspace-rail-note">Emoro Building<br />Emporo Plumbing</p>
      </nav>
      <div className="oro-workspace-content">{children}</div>
    </div>
  );
}
