"use client";

import { useEffect, useMemo, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { fieldClass } from "@/components/jobs/ui";
import { filterSnippets, snippetCategories, type LibrarySnippet } from "@/lib/jobs-app/notes-library";
import type { Business } from "@/lib/jobs-app/types";

export function SnippetPicker({
  business,
  onInsert,
}: {
  business: Business;
  onInsert: (text: string) => void;
}) {
  const [rows, setRows] = useState<LibrarySnippet[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancel = false;
    postJobs<{ rows: LibrarySnippet[] }>("/jobs/api/library", { mode: "list", business })
      .then((result) => { if (!cancel) setRows(result.rows); })
      .catch((reason) => {
        if (cancel) return;
        if (reason instanceof JobsClientError && reason.status === 401) return;
        setRows([]);
      });
    return () => { cancel = true; };
  }, [business]);

  const categories = useMemo(() => snippetCategories(rows), [rows]);
  const shown = useMemo(() => filterSnippets(rows, { query, category, business }).slice(0, 12), [rows, query, category, business]);

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-black p-3">
      <button type="button" className="min-h-11 text-left text-base font-semibold underline" onClick={() => setOpen((current) => !current)}>
        {open ? "Hide library snippets" : "Insert a library snippet"}
      </button>
      {open ? (
        <>
          <label className="flex flex-col gap-1 text-sm">
            Search snippets
            <input value={query} onChange={(event) => setQuery(event.target.value)} className={fieldClass} placeholder="Moisture, waterproofing, keys" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Category
            <select value={category} onChange={(event) => setCategory(event.target.value)} className={fieldClass}>
              <option value="">All categories</option>
              {categories.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          {shown.length === 0 ? <p className="text-sm">No snippets match.</p> : null}
          {shown.map((row) => (
            <button
              key={row.id}
              type="button"
              className="min-h-11 rounded-2xl border border-black px-3 py-2 text-left text-base"
              onClick={() => onInsert(row.body)}
            >
              <span className="block font-semibold">{row.title}</span>
              <span className="block text-sm">{row.body}</span>
            </button>
          ))}
        </>
      ) : null}
    </div>
  );
}
