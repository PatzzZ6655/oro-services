import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { indexablePaths, menuLinks, barLinks } from "@/lib/content";
import {
  buildPriceListView,
  defaultServiceCatalogue,
  lookupWording,
  priceListPublicText,
} from "@/lib/platform/service-catalogue/index";

test("the Price List view uses price_list wording and keeps specialist leak detection at $550–$750 inc GST", () => {
  const view = buildPriceListView();
  assert.equal(view.title, "Price List");
  assert.deepEqual(
    view.businesses.map((business) => business.heading),
    ["Emoro Building", "Emporo Plumbing"],
  );
  assert.deepEqual(
    view.businesses[0]!.trades.map((trade) => trade.heading),
    ["Handyman"],
  );
  assert.deepEqual(
    view.businesses[1]!.trades.map((trade) => trade.heading),
    ["Plumbing", "Specialist Leak Detection"],
  );

  const publicText = priceListPublicText(view);
  for (const item of defaultServiceCatalogue) {
    assert.equal(publicText.includes(item.priceListWording), true, item.priceListWording);
    assert.equal(publicText.includes(item.quotationWording), false, item.serviceId);
    if (!item.priceListWording.includes(item.taxInvoiceWording)) {
      assert.equal(publicText.includes(item.taxInvoiceWording), false, item.taxInvoiceWording);
    }
  }

  const leak = lookupWording("emp-partner-specialist-leak-detection", "price_list");
  assert.match(leak, /\$550\.00–\$750\.00 inc GST/);
  assert.equal(publicText.includes(leak), true);
  assert.equal(publicText.includes("$550.00–$750.00 inc GST"), true);
  assert.match(publicText, /\$550/);
  assert.match(publicText, /\$750/);
  assert.match(publicText, /inc GST/);
});

test("the Price List view summarises same-visit billing, handyman materials, and GST", () => {
  const view = buildPriceListView();
  const rules = view.rules.map((rule) => `${rule.heading} ${rule.body}`).join("\n");
  assert.match(rules, /Same-visit work/);
  assert.match(rules, /highest first-hour or 30-minute minimum/);
  assert.match(rules, /15-minute/);
  assert.match(rules, /Handyman materials/);
  assert.match(rules, /\$10\.00 or less are included/);
  assert.match(rules, /plus 30%/);
  assert.match(rules, /sourcing, fuel and travel/);
  assert.match(rules, /GST/);
  assert.match(rules, /10%/);
  assert.match(rules, /including GST/);
});

test("the Price List view never exposes internal IDs, org keys, or other catalogue columns", () => {
  const view = buildPriceListView();
  const serialised = JSON.stringify(view);
  const publicText = priceListPublicText(view);

  for (const item of defaultServiceCatalogue) {
    assert.equal(serialised.includes(item.serviceId), false, item.serviceId);
    assert.equal(publicText.includes(item.serviceId), false, item.serviceId);
  }

  assert.equal(serialised.includes("orgId"), false);
  assert.equal(serialised.includes('"oro"'), false);
  assert.equal(serialised.includes("serviceId"), false);
  assert.equal(serialised.includes("standardRateExGstCents"), false);
  assert.equal(serialised.includes("quotationWording"), false);
  assert.equal(serialised.includes("taxInvoiceWording"), false);
  assert.equal(serialised.includes("sortOrder"), false);
  assert.equal(/\bemp-plumb-|\bemb-handy-|\bemp-partner-/.test(serialised), false);
  assert.equal(publicText.includes("PRICE_LIST_TOKEN"), false);
});

test("the unlisted Price List route stays noindex, uncached, and off the public sitemap", () => {
  const page = readFileSync(new URL("../src/app/price-list/[token]/page.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../src/app/price-list/layout.tsx", import.meta.url), "utf8");
  const view = readFileSync(new URL("../src/components/price-list-view.tsx", import.meta.url), "utf8");
  const robots = readFileSync(new URL("../src/app/robots.ts", import.meta.url), "utf8");
  const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  const sitemap = readFileSync(new URL("../src/app/sitemap.ts", import.meta.url), "utf8");

  assert.match(page, /robots: \{ index: false, follow: false/);
  assert.match(page, /await connection\(\)/);
  assert.match(page, /priceListTokenAccepted/);
  assert.match(page, /notFound\(\)/);
  assert.match(page, /buildPriceListView/);
  assert.equal(page.includes("pageMetadata"), false);
  const proxy = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  assert.match(proxy, /priceListTokenAccepted/);
  assert.match(proxy, /price-list-denied/);
  assert.match(proxy, /\/price-list\/:path\*/);
  assert.match(layout, /index: false, follow: false/);
  assert.match(view, /buildPriceListView|PriceListView/);
  assert.equal(view.includes("serviceId"), false);
  assert.equal(view.includes("orgId"), false);

  assert.match(robots, /\/price-list/);
  assert.match(config, /source: "\/price-list"/);
  assert.match(config, /source: "\/price-list\/:path\*"/);
  assert.match(config, /X-Robots-Tag/);
  assert.match(config, /private, no-store/);
  assert.equal(sitemap.includes("price-list"), false);

  assert.equal(indexablePaths().some((entry) => entry.path.startsWith("/price-list")), false);
  const nav = [...barLinks, ...menuLinks].map((link) => String(link.href));
  assert.equal(nav.some((href) => href.includes("price-list")), false);

  const footer = readFileSync(new URL("../src/components/site-footer.tsx", import.meta.url), "utf8");
  assert.equal(footer.includes("price-list"), false);
});
