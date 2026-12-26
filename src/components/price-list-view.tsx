import Link from "next/link";
import { LogoImage } from "@/components/logo-image";
import { brands } from "@/lib/content";
import type { PriceListView } from "@/lib/platform/service-catalogue/price-list";

const brandById = {
  emoro: brands.find((brand) => brand.id === "emoro")!,
  emporo: brands.find((brand) => brand.id === "emporo")!,
};

export function PriceListView({ view }: { view: PriceListView }) {
  return (
    <article className="price-list-page mx-auto max-w-lg px-4 pb-16 pt-28 text-base leading-relaxed text-slate-800 sm:max-w-2xl sm:px-6 md:pt-32">
      <h1 className="text-3xl font-black tracking-tight text-brand-navy sm:text-4xl">{view.title}</h1>
      <p className="mt-3 text-sm text-slate-600 sm:text-base">{view.intro}</p>
      <p className="mt-3 text-sm text-slate-500">ORO Services · Emoro Building and Emporo Plumbing</p>

      <nav aria-label="Price list sections" className="mt-6 flex flex-wrap gap-2">
        {view.businesses.map((business) => (
          <a
            key={business.business}
            href={`#${business.business}`}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold ${
              business.business === "emoro"
                ? "border-[#e4d3a2] bg-[#fbf6ea] text-[#7a5b16]"
                : "border-slate-200 bg-slate-50 text-brand-blue"
            }`}
          >
            {business.heading}
          </a>
        ))}
        <a
          href="#how-we-bill"
          className="inline-flex min-h-11 items-center rounded-full border border-slate-200 bg-white px-4 text-sm font-semibold text-brand-navy"
        >
          {view.rulesHeading}
        </a>
      </nav>

      <div className="mt-8 space-y-8">
        {view.businesses.map((business) => {
          const brand = brandById[business.business];
          const emoro = business.business === "emoro";
          return (
            <section
              key={business.business}
              id={business.business}
              className={`scroll-mt-28 overflow-hidden rounded-3xl border bg-white shadow-sm ${
                emoro ? "border-[#e4d3a2]" : "border-slate-200"
              }`}
            >
              <header
                className={`flex items-center gap-3 border-b px-4 py-4 sm:px-6 ${
                  emoro ? "border-[#e4d3a2] bg-[#fbf6ea]" : "border-slate-200 bg-slate-50"
                }`}
              >
                <span className="inline-flex rounded-lg bg-white px-2 py-1 ring-1 ring-slate-200">
                  <LogoImage
                    src={brand.logo}
                    alt={brand.name}
                    width={brand.logoWidth}
                    height={brand.logoHeight}
                    sizes="128px"
                    className="h-8 w-auto"
                  />
                </span>
                <div>
                  <h2 className="text-lg font-bold text-brand-navy">{business.heading}</h2>
                  <p className={`text-xs font-semibold uppercase tracking-wider ${emoro ? "text-[#8a6a22]" : "text-brand-blue"}`}>
                    {emoro ? "Handyman" : "Plumbing"}
                  </p>
                </div>
              </header>

              <div className="space-y-6 px-4 py-5 sm:px-6">
                {business.trades.map((trade) => (
                  <div key={trade.tradeCategory} className="space-y-3">
                    <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">{trade.heading}</h3>
                    <ul className="space-y-3">
                      {trade.items.map((item) => (
                        <li
                          key={item.wording}
                          className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3 text-sm leading-relaxed text-slate-800 sm:text-base"
                        >
                          {item.wording}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      <section id="how-we-bill" className="mt-8 scroll-mt-28 rounded-3xl border border-slate-200 bg-white px-4 py-5 shadow-sm sm:px-6">
        <h2 className="text-xl font-bold text-brand-navy">{view.rulesHeading}</h2>
        <div className="mt-4 space-y-4">
          {view.rules.map((rule) => (
            <div key={rule.heading} className="space-y-1">
              <h3 className="text-base font-semibold text-brand-navy">{rule.heading}</h3>
              <p className="text-sm leading-relaxed text-slate-700 sm:text-base">{rule.body}</p>
            </div>
          ))}
        </div>
      </section>

      <p className="mt-8 text-sm text-slate-600">
        {view.termsNote}{" "}
        <Link href="/terms" className="font-semibold text-brand-navy underline">
          Read the terms
        </Link>
        .
      </p>
    </article>
  );
}
