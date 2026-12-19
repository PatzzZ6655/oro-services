"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { DeskNav } from "@/components/jobs/desk-nav";
import { fieldClass } from "@/components/jobs/ui";
import { categoryDisplayLabel, categoryGroupKey, filterSnippets, snippetCategories, type LibraryBusiness, type LibraryKind, type LibrarySnippet } from "@/lib/jobs-app/notes-library";
import type { PriceIndexRow } from "@/lib/jobs-app/price-index";

const emptyForm = {
  id: "",
  kind: "note" as LibraryKind,
  business: "both" as LibraryBusiness,
  category: "",
  tags: "",
  title: "",
  body: "",
};

function money(value: number): string {
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(value);
}

export function LibraryDesk() {
  const [rows, setRows] = useState<LibrarySnippet[] | null>(null);
  const [prices, setPrices] = useState<PriceIndexRow[] | null>(null);
  const [tab, setTab] = useState<"notes" | "prices">("notes");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [business, setBusiness] = useState<LibraryBusiness | "all">("all");
  const [form, setForm] = useState(emptyForm);
  const [formOpen, setFormOpen] = useState(false);
  const [openCategory, setOpenCategory] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  function load() {
    setError("");
    return postJobs<{ rows: LibrarySnippet[] }>("/jobs/api/library", { mode: "list", includeArchived: true })
      .then((result) => setRows(result.rows))
      .catch((reason) => {
        setRows([]);
        setError(reason instanceof JobsClientError ? reason.message : "The library could not be loaded.");
      });
  }

  useEffect(() => {
    void load();
    void postJobs<{ rows: PriceIndexRow[] }>("/jobs/api/library", { mode: "prices" })
      .then((result) => setPrices(result.rows))
      .catch(() => setPrices([]));
  }, []);

  const categories = useMemo(() => snippetCategories(rows ?? []), [rows]);
  const shown = useMemo(() => filterSnippets(rows ?? [], {
    query,
    category: "",
    business: business === "all" ? "" : business,
    includeArchived: true,
  }).filter((row) => !category || categoryGroupKey(row.category) === category), [rows, query, category, business]);
  const grouped = useMemo(() => {
    const map = new Map<string, LibrarySnippet[]>();
    for (const row of shown) {
      const key = categoryGroupKey(row.category);
      map.set(key, [...(map.get(key) ?? []), row]);
    }
    return [...map.entries()];
  }, [shown]);
  const counts = {
    wording: (rows ?? []).filter((row) => row.kind === "wording").length,
    clause: (rows ?? []).filter((row) => row.kind === "clause").length,
    note: (rows ?? []).filter((row) => row.kind === "note").length,
  };

  async function save() {
    setError("");
    setNote("");
    try {
      await postJobs("/jobs/api/library", {
        mode: "save",
        id: form.id,
        kind: form.kind,
        business: form.business,
        category: form.category,
        tags: form.tags,
        title: form.title,
        body: form.body,
      });
      setForm(emptyForm);
      setFormOpen(false);
      setNote("Snippet saved.");
      await load();
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The snippet could not be saved.");
    }
  }

  async function archive(id: string) {
    setError("");
    setNote("");
    try {
      await postJobs("/jobs/api/library", { mode: "archive", id });
      setNote("Snippet archived.");
      await load();
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The snippet could not be archived.");
    }
  }

  function edit(row: LibrarySnippet) {
    setForm({
      id: row.id,
      kind: row.kind,
      business: row.business,
      category: row.category,
      tags: row.tags.join(", "),
      title: row.title,
      body: row.body,
    });
    setFormOpen(true);
  }

  return (
    <div className="min-h-dvh bg-white text-black">
      <div className="flex min-h-dvh flex-col min-[1100px]:hidden px-4 py-6">
        <Link href="/jobs/list" className="text-sm font-semibold underline">Jobs</Link>
        <h1 className="mt-2 text-xl font-semibold">Notes library</h1>
        <p className="mt-3 text-base">Open this page on a desktop screen.</p>
        <Link href="/jobs/list" className="mt-3 text-base font-semibold underline">Open the job list</Link>
      </div>
      <div className="hidden min-h-dvh min-[1100px]:flex min-[1100px]:flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-black px-6 py-4">
          <div>
            <DeskNav current="library" />
            <h1 className="mt-1 text-2xl font-semibold">Notes library</h1>
          </div>
          <button type="button" className="min-h-11 rounded-full border border-black px-4 text-sm font-semibold" onClick={() => { setForm(emptyForm); setFormOpen(true); }}>Add snippet</button>
        </header>
        <div className="flex gap-2 border-b border-black px-6 py-3">
          <button type="button" aria-pressed={tab === "notes"} onClick={() => setTab("notes")} className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${tab === "notes" ? "border-black bg-black text-white" : "border-slate-300"}`}>Notes {rows ? rows.length : ""}</button>
          <button type="button" aria-pressed={tab === "prices"} onClick={() => setTab("prices")} className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${tab === "prices" ? "border-black bg-black text-white" : "border-slate-300"}`}>Price reference {prices ? prices.length : ""}</button>
        </div>
        {tab === "prices" ? (
          <section className="px-6 py-4">
            {prices === null ? <p className="text-base">Loading</p> : null}
            {prices && prices.length === 0 ? <p className="text-base">No price reference rows.</p> : null}
            {prices && prices.length > 0 ? (
              <table className="w-full border-separate border-spacing-0 text-left text-sm">
                <thead>
                  <tr className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <th className="border-b border-slate-200 px-3 py-2">Work type</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Count</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Min</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Median</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Max</th>
                  </tr>
                </thead>
                <tbody>
                  {prices.map((row) => (
                    <tr key={`${row.business}:${row.workType}`}>
                      <td className="border-b border-slate-200 px-3 py-2">{row.workType}</td>
                      <td className="border-b border-slate-200 px-3 py-2 text-right tabular-nums">{row.sampleCount}</td>
                      <td className="border-b border-slate-200 px-3 py-2 text-right tabular-nums">{money(row.minAmount)}</td>
                      <td className="border-b border-slate-200 px-3 py-2 text-right tabular-nums">{money(row.medianAmount)}</td>
                      <td className="border-b border-slate-200 px-3 py-2 text-right tabular-nums">{money(row.maxAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>
        ) : (
          <div className="flex flex-1 flex-col gap-3 px-6 py-4">
            <div className="flex flex-wrap gap-2">
              <input value={query} onChange={(event) => setQuery(event.target.value)} className={`${fieldClass} max-w-sm`} placeholder="Search title or wording" />
              <select value={category} onChange={(event) => setCategory(event.target.value)} className={`${fieldClass} max-w-xs`}>
                <option value="">All categories</option>
                {[...new Map(categories.map((item) => [categoryGroupKey(item), categoryDisplayLabel(item)])).entries()].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
              <select value={business} onChange={(event) => setBusiness(event.target.value as LibraryBusiness | "all")} className={`${fieldClass} max-w-xs`}>
                <option value="all">All businesses</option>
                <option value="both">Both</option>
                <option value="emoro">Emoro</option>
                <option value="emporo">Emporo</option>
              </select>
            </div>
            <p className="text-sm text-slate-600">{rows === null ? "Loading" : `${shown.length} shown · ${counts.wording} wording · ${counts.clause} clause · ${counts.note} note · ${grouped.length} categories`}</p>
            {error ? <p className="text-base">{error}</p> : null}
            {note ? <p className="text-base">{note}</p> : null}
            {grouped.map(([name, items]) => (
              <section key={name} className="rounded-2xl border border-slate-200">
                <button type="button" className="flex min-h-11 w-full items-center justify-between px-3 text-left text-sm font-semibold" onClick={() => setOpenCategory((current) => current === name ? "" : name)}>
                  <span>{categoryDisplayLabel(name)}</span>
                  <span className="tabular-nums text-slate-500">{items.length}</span>
                </button>
                {openCategory === name || category === name || query.trim() ? items.map((row) => (
                  <article key={row.id} className={`border-t border-slate-200 p-3 ${row.active ? "" : "opacity-60"}`}>
                    <p className="text-sm text-neutral-600">{row.kind} · {row.business}{row.active ? "" : " · Archived"}</p>
                    <h2 className="text-lg font-semibold">{row.title}</h2>
                    <p className="mt-1 text-base">{row.body}</p>
                    <div className="mt-2 flex gap-3">
                      <button type="button" className="text-sm font-semibold underline" onClick={() => edit(row)}>Edit</button>
                      {row.active ? <button type="button" className="text-sm font-semibold underline" onClick={() => void archive(row.id)}>Archive</button> : null}
                    </div>
                  </article>
                )) : null}
              </section>
            ))}
          </div>
        )}
        {formOpen ? (
          <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40">
            <aside className="flex h-full w-full max-w-md flex-col gap-3 overflow-y-auto bg-white p-4">
              <h2 className="text-lg font-semibold">{form.id ? "Edit snippet" : "Add snippet"}</h2>
              <label className="flex flex-col gap-1 text-sm">Kind
                <select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as LibraryKind })} className={fieldClass}>
                  <option value="note">Note</option>
                  <option value="clause">Clause</option>
                  <option value="wording">Wording</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">Business
                <select value={form.business} onChange={(event) => setForm({ ...form, business: event.target.value as LibraryBusiness })} className={fieldClass}>
                  <option value="both">Both</option>
                  <option value="emoro">Emoro</option>
                  <option value="emporo">Emporo</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">Category
                <input value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} className={fieldClass} />
              </label>
              <label className="flex flex-col gap-1 text-sm">Tags
                <input value={form.tags} onChange={(event) => setForm({ ...form, tags: event.target.value })} className={fieldClass} placeholder="leak, moisture" />
              </label>
              <label className="flex flex-col gap-1 text-sm">Title
                <input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} className={fieldClass} />
              </label>
              <label className="flex flex-col gap-1 text-sm">Wording
                <textarea value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} rows={8} className={`${fieldClass} py-3`} />
              </label>
              <button type="button" className="min-h-11 rounded-2xl bg-black px-4 text-base font-semibold text-white" onClick={() => void save()}>Save snippet</button>
              <button type="button" className="min-h-11 text-base font-semibold underline" onClick={() => { setForm(emptyForm); setFormOpen(false); }}>Close</button>
            </aside>
          </div>
        ) : null}
      </div>
    </div>
  );
}
