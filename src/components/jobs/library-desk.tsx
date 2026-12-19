"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { DeskNav } from "@/components/jobs/desk-nav";
import { fieldClass } from "@/components/jobs/ui";
import { filterSnippets, snippetCategories, type LibraryBusiness, type LibraryKind, type LibrarySnippet } from "@/lib/jobs-app/notes-library";

const emptyForm = {
  id: "",
  kind: "note" as LibraryKind,
  business: "both" as LibraryBusiness,
  category: "",
  tags: "",
  title: "",
  body: "",
};

export function LibraryDesk() {
  const [rows, setRows] = useState<LibrarySnippet[] | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [business, setBusiness] = useState<LibraryBusiness | "all">("all");
  const [form, setForm] = useState(emptyForm);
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
  }, []);

  const categories = useMemo(() => snippetCategories(rows ?? []), [rows]);
  const shown = useMemo(() => filterSnippets(rows ?? [], {
    query,
    category,
    business: business === "all" ? "" : business,
    includeArchived: true,
  }), [rows, query, category, business]);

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
            <DeskNav current="jobs" />
            <h1 className="mt-1 text-2xl font-semibold">Notes library</h1>
          </div>
        </header>
        <div className="grid flex-1 grid-cols-[minmax(0,1fr)_22rem] gap-6 px-6 py-4">
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <input value={query} onChange={(event) => setQuery(event.target.value)} className={`${fieldClass} max-w-sm`} placeholder="Search title or wording" />
              <select value={category} onChange={(event) => setCategory(event.target.value)} className={`${fieldClass} max-w-xs`}>
                <option value="">All categories</option>
                {categories.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
              <select value={business} onChange={(event) => setBusiness(event.target.value as LibraryBusiness | "all")} className={`${fieldClass} max-w-xs`}>
                <option value="all">All businesses</option>
                <option value="both">Both</option>
                <option value="emoro">Emoro</option>
                <option value="emporo">Emporo</option>
              </select>
            </div>
            {error ? <p className="text-base">{error}</p> : null}
            {note ? <p className="text-base">{note}</p> : null}
            {rows === null ? <p className="text-base">Loading</p> : null}
            {shown.map((row) => (
              <article key={row.id} className={`rounded-2xl border border-black p-3 ${row.active ? "" : "opacity-60"}`}>
                <p className="text-sm text-neutral-600">{row.kind} · {row.business} · {row.category || "Uncategorised"}{row.active ? "" : " · Archived"}</p>
                <h2 className="text-lg font-semibold">{row.title}</h2>
                <p className="mt-1 text-base">{row.body}</p>
                <div className="mt-2 flex gap-3">
                  <button type="button" className="text-sm font-semibold underline" onClick={() => setForm({
                    id: row.id,
                    kind: row.kind,
                    business: row.business,
                    category: row.category,
                    tags: row.tags.join(", "),
                    title: row.title,
                    body: row.body,
                  })}>Edit</button>
                  {row.active ? <button type="button" className="text-sm font-semibold underline" onClick={() => void archive(row.id)}>Archive</button> : null}
                </div>
              </article>
            ))}
          </section>
          <aside className="flex flex-col gap-3 rounded-2xl border border-black p-4">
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
            {form.id ? <button type="button" className="min-h-11 text-base font-semibold underline" onClick={() => setForm(emptyForm)}>Clear</button> : null}
          </aside>
        </div>
      </div>
    </div>
  );
}
