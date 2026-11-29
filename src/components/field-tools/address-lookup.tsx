"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { FieldLink, MatchKind, UtilityGroup } from "@/lib/field-tools/lga";
import type { AddressHit, LookupBody } from "@/lib/field-tools/result";

const fieldClass =
  "mt-1 w-full min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy";

const buttonClass =
  "flex min-h-12 items-center justify-center rounded-xl bg-brand-navy px-4 text-sm font-semibold text-white disabled:opacity-60";

export function AddressLookup({ councils }: { councils: { lgaCode: string; name: string }[] }) {
  const [query, setQuery] = useState("");
  const [lgaCode, setLgaCode] = useState(councils[0]?.lgaCode ?? "");
  const [locality, setLocality] = useState("");
  const [pending, setPending] = useState(false);
  const [body, setBody] = useState<LookupBody | null>(null);
  const [suggestions, setSuggestions] = useState<AddressHit[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const listId = useId();
  const suggestAbort = useRef<AbortController | null>(null);
  const pickedAddress = useRef("");

  async function send(payload: Record<string, string>) {
    setPending(true);
    try {
      const response = await fetch("/internal/api/field-tools", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as LookupBody;
      setBody(data && typeof data === "object" && "ok" in data ? data : { ok: false, message: "Address search didn't respond. Pick the council below, or try the address again." });
    } catch {
      setBody({ ok: false, message: "Address search didn't respond. Pick the council below, or try the address again." });
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    const typed = query.trim();
    if (typed.length < 4 || typed === pickedAddress.current) {
      suggestAbort.current?.abort();
      setSuggestions([]);
      setSuggesting(false);
      setSuggestionsOpen(false);
      return;
    }
    const handle = setTimeout(() => {
      suggestAbort.current?.abort();
      const controller = new AbortController();
      suggestAbort.current = controller;
      setSuggesting(true);
      void fetch("/internal/api/field-tools", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ suggest: typed }),
        signal: controller.signal,
      })
        .then((response) => response.json())
        .then((data: { ok?: boolean; suggestions?: AddressHit[] }) => {
          if (controller.signal.aborted) return;
          const next = data?.ok && Array.isArray(data.suggestions) ? data.suggestions : [];
          setSuggestions(next);
          setActiveSuggestion(-1);
          setSuggestionsOpen(next.length > 0);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSuggestions([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSuggesting(false);
        });
    }, 300);
    return () => {
      clearTimeout(handle);
      suggestAbort.current?.abort();
    };
  }, [query]);

  function pickSuggestion(hit: AddressHit) {
    pickedAddress.current = hit.eziAddress;
    setQuery(hit.eziAddress);
    setSuggestionsOpen(false);
    setSuggestions([]);
    void send({ eziAddress: hit.eziAddress });
  }

  function onAddressKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!suggestionsOpen || suggestions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveSuggestion((current) => (current + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveSuggestion((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
    } else if (event.key === "Escape") {
      setSuggestionsOpen(false);
    } else if (event.key === "Enter" && activeSuggestion >= 0) {
      event.preventDefault();
      const hit = suggestions[activeSuggestion];
      if (hit) pickSuggestion(hit);
    }
  }

  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSuggestionsOpen(false);
    const data = new FormData(event.currentTarget);
    void send({ query: String(data.get("query") ?? "") });
  }

  function onCouncil(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void send({ lgaCode: String(data.get("lgaCode") ?? ""), locality: String(data.get("locality") ?? "") });
  }

  const failed = body?.ok === false;

  return (
    <div className="mt-4 space-y-4">
      <form onSubmit={onSearch} className="rounded-2xl border border-slate-200 bg-white p-4">
        <label htmlFor="field-address" className="block text-sm font-medium text-slate-800">
          Address
        </label>
        <div className="relative">
          <input
            id="field-address"
            name="query"
            value={query}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestionsOpen}
            aria-controls={listId}
            aria-activedescendant={activeSuggestion >= 0 ? `${listId}-${activeSuggestion}` : undefined}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onAddressKeyDown}
            onBlur={() => setTimeout(() => setSuggestionsOpen(false), 150)}
            autoComplete="off"
            placeholder="2/15 Smith St, Bentleigh"
            className={fieldClass}
          />
          {suggestionsOpen ? (
            <ul id={listId} role="listbox" className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
              {suggestions.map((hit, index) => (
                <li key={hit.eziAddress} id={`${listId}-${index}`} role="option" aria-selected={index === activeSuggestion}>
                  <button
                    type="button"
                    className={`block w-full px-3 py-2 text-left text-sm ${index === activeSuggestion ? "bg-slate-100" : "bg-white"}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pickSuggestion(hit)}
                  >
                    {hit.eziAddress}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {suggesting ? <p className="mt-1 text-xs text-slate-500">Looking up streets…</p> : null}
        <button type="submit" className={`${buttonClass} mt-3 w-full`} disabled={pending}>
          {pending ? "Searching Vicmap…" : "Look up"}
        </button>
      </form>

      <form onSubmit={onCouncil} className={`rounded-2xl border bg-white p-4 ${failed ? "border-amber-400" : "border-slate-200"}`}>
        <h2 className="text-base font-semibold text-brand-navy">Or pick the council</h2>
        <p className="mt-1 text-sm text-slate-600">Use this when the address search does not answer. Add the suburb to match a split.</p>
        <label htmlFor="field-council" className="mt-3 block text-sm font-medium text-slate-800">
          Council
        </label>
        <select id="field-council" name="lgaCode" value={lgaCode} onChange={(event) => setLgaCode(event.target.value)} className={fieldClass}>
          {councils.map((council) => (
            <option key={council.lgaCode} value={council.lgaCode}>
              {council.name}
            </option>
          ))}
        </select>
        <label htmlFor="field-suburb" className="mt-3 block text-sm font-medium text-slate-800">
          Suburb (optional)
        </label>
        <input id="field-suburb" name="locality" value={locality} onChange={(event) => setLocality(event.target.value)} className={fieldClass} />
        <button type="submit" className={`${buttonClass} mt-3 w-full`} disabled={pending || !lgaCode}>
          Use this council
        </button>
      </form>

      <div aria-live="polite">
        {body && !body.ok ? (
          <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            {body.message}
          </p>
        ) : null}
        {body?.ok && body.kind === "choices" ? <Choices body={body} pending={pending} onPick={(eziAddress) => void send({ eziAddress })} /> : null}
        {body?.ok && body.kind === "result" ? <Result body={body} /> : null}
      </div>
    </div>
  );
}

function Choices({
  body,
  pending,
  onPick,
}: {
  body: Extract<LookupBody, { kind: "choices" }>;
  pending: boolean;
  onPick: (eziAddress: string) => void;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="text-base font-semibold text-brand-navy">{body.message}</h2>
      <ul className="mt-3 space-y-2">
        {body.candidates.map((candidate) => (
          <li key={candidate.eziAddress}>
            <button type="button" className={`${buttonClass} w-full`} disabled={pending} onClick={() => onPick(candidate.eziAddress)}>
              {candidate.eziAddress}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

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

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-t border-slate-100 py-2 text-sm first:border-t-0">
      <div className="text-slate-500">{label}</div>
      <div className="mt-0.5 break-words text-slate-900">{children}</div>
    </div>
  );
}

function phoneLink(value: string) {
  const digits = value.replace(/[^\d+]/g, "");
  return digits ? <a href={`tel:${digits}`}>{value}</a> : value;
}

function Result({ body }: { body: Extract<LookupBody, { kind: "result" }> }) {
  const council = body.council;
  return (
    <div className="space-y-3">
      {body.message ? <p className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">{body.message}</p> : null}
      {body.address ? (
        <p className="text-sm text-slate-700">
          <span className="text-slate-500">Vicmap address: </span>
          {body.address.eziAddress}
        </p>
      ) : (
        <p className="text-sm text-slate-500">No street address. Council chosen from the list.</p>
      )}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-brand-navy">{council?.name ?? "Council"}</h2>
        <Row label="LGA code">{body.lgaCode ?? <Missing />}</Row>
        <Row label="LGA name">{body.gazettedLgaName ?? <Missing />}</Row>
        <Row label="Phone">{council?.phone ? phoneLink(council.phone) : <Missing />}</Row>
        <Row label="Website">{council?.website ? <Ext href={council.website}>Website</Ext> : <Missing />}</Row>
        <Row label="Building permits">{council?.buildingPermitUrl ? <Ext href={council.buildingPermitUrl}>Building permits</Ext> : <Missing />}</Row>
        <Row label="Planning permits">{council?.planningPermitUrl ? <Ext href={council.planningPermitUrl}>Planning permits</Ext> : <Missing />}</Row>
        <Row label="Hard rubbish">{council?.hardRubbishUrl ? <Ext href={council.hardRubbishUrl}>Hard rubbish</Ext> : <Missing />}</Row>
        <Row label="Legal point of discharge">
          {council?.legalPointOfDischargeUrl ? <Ext href={council.legalPointOfDischargeUrl}>Legal point of discharge</Ext> : <Missing />}
        </Row>
        <Row label="Phone source">{council?.phoneSourceUrl ? <Ext href={council.phoneSourceUrl}>Source</Ext> : <Missing />}</Row>
        <Row label="Website source">{council?.websiteSourceUrl ? <Ext href={council.websiteSourceUrl}>Source</Ext> : <Missing />}</Row>
      </section>
      <UtilitySection title="Water" group={body.water} />
      <UtilitySection title="Gas" group={body.gas} />
      <UtilitySection title="Electricity" group={body.electricity} />
    </div>
  );
}

const matchLabel: Record<MatchKind, string | null> = {
  only: null,
  match: "Suburb list match",
  mixed: "Mixed locality",
  other: "Other candidate",
};

function UtilitySection({ title, group }: { title: string; group: UtilityGroup }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="text-base font-semibold text-brand-navy">{title}</h2>
      {group.note ? <p className="mt-2 text-sm text-slate-700">{group.note}</p> : null}
      {group.providers.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">not found</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {group.providers.map((provider) => {
            const badge = matchLabel[provider.match];
            return (
              <li key={provider.name} className="rounded-xl border border-slate-200 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{provider.name}</h3>
                  {badge ? (
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-xs font-semibold ${
                        provider.match === "match"
                          ? "bg-brand-navy text-white"
                          : provider.match === "mixed"
                            ? "bg-amber-100 text-amber-950"
                            : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {badge}
                    </span>
                  ) : null}
                  {provider.onSuburbList === true ? <span className="text-xs text-slate-500">On the official suburb list</span> : null}
                  {provider.onSuburbList === false ? <span className="text-xs text-slate-500">Not on the published suburb list</span> : null}
                </div>
                {provider.phones.map((phone) => (
                  <Row key={phone.label} label={phone.label}>
                    {phone.url ? phoneLink(phone.url) : <Missing />}
                  </Row>
                ))}
                {provider.applications.map((link) => (
                  <LinkRow key={link.label} link={link} />
                ))}
                <Row label="Website">{provider.website ? <Ext href={provider.website}>Website</Ext> : <Missing />}</Row>
                <Row label="Address check">{provider.addressCheckUrl ? <Ext href={provider.addressCheckUrl}>Address check</Ext> : <Missing />}</Row>
                <Row label="Source">{provider.sourceUrl ? <Ext href={provider.sourceUrl}>Source</Ext> : <Missing />}</Row>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function LinkRow({ link }: { link: FieldLink }) {
  return <Row label={link.label}>{link.url ? <Ext href={link.url}>{link.label}</Ext> : <Missing />}</Row>;
}
