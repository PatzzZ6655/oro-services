import { alwaysOnGroups, type AlwaysGroup } from "@/lib/field-tools/pack";

function Missing() {
  return <span className="text-slate-500">not found</span>;
}

function Ext({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
      {children}
    </a>
  );
}

function Group({ group }: { group: AlwaysGroup }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <h3 className="text-base font-semibold text-brand-navy">{group.title}</h3>
      <p className="mt-2 text-sm text-slate-800">
        <span className="text-slate-500">Phone: </span>
        {group.phone ? <a href={`tel:${group.phone.replace(/[^\d+]/g, "")}`}>{group.phone}</a> : <Missing />}
      </p>
      {group.note ? <p className="mt-2 text-sm text-slate-600">{group.note}</p> : null}
      <ul className="mt-2 space-y-1 text-sm">
        {group.links.map((link) => (
          <li key={link.label}>
            {link.url ? <Ext href={link.url}>{link.label}</Ext> : <span>{link.label}: <Missing /></span>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm">
        {group.sourceUrl ? <Ext href={group.sourceUrl}>Source</Ext> : <span>Source: <Missing /></span>}
      </p>
    </section>
  );
}

export function AlwaysOn() {
  const groups = alwaysOnGroups();
  return (
    <section className="mt-6" aria-label="Statewide links">
      <h2 className="text-lg font-semibold text-brand-navy">Every job</h2>
      <div className="mt-3 grid gap-3">{groups.map((group) => <Group key={group.title} group={group} />)}</div>
    </section>
  );
}
