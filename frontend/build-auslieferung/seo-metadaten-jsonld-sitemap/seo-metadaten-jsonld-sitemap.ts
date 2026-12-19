/*
SEO-Bausteine ohne Framework: Meta-Tags, Open Graph, JSON-LD, Sitemap, robots.txt

Wozu:      Suchmaschinen und Link-Vorschauen (Messenger, Social Media) lesen nur das HTML. Diese Datei
           erzeugt alles, was dort stehen muss, als reine Funktionen: Kurzbeschreibung, absolute URLs,
           schema.org-Produktdaten, Sitemap über alle Seiten einer paginierten API, robots.txt.
           Die Next.js-Fassung (gleicher Ordner, .tsx) benutzt dieselben Regeln über die Metadata-API.
Ablauf:    1. Beschreibung glätten und auf 160 Zeichen kürzen (mehr zeigt Google nicht an).
           2. Relative Pfade mit der öffentlichen Adresse absolut machen (Open Graph verlangt absolute URLs).
           3. Produkt als JSON-LD beschreiben, Verfügbarkeit auf schema.org-Werte abbilden.
           4. JSON-LD für das <script>-Tag escapen ("<" wird zu \u003c).
           5. Sitemap: feste Seiten plus alle Produkte seitenweise, mit zwei Abbruchbedingungen.
           6. robots.txt: private Pfade vom Crawlen ausnehmen, Sitemap nennen.
Herkunft:  eigenes Projekt (privat): frontend/lib/server-api.ts, frontend/app/(app)/shop/[id]/page.tsx,
           frontend/app/sitemap.ts, frontend/app/robots.ts
Braucht:   nichts (Node 22 führt die Datei direkt aus)
Starten:   node seo-metadaten-jsonld-sitemap.ts
Geprüft:   ja, am 2026-11-15 mit node seo-metadaten-jsonld-sitemap.ts und tsc --noEmit --strict
*/
import assert from "node:assert/strict";

export interface Product {
  id: string;
  title: string;
  description: string;
  images: string[]; // relativ (/media/…) oder schon absolut
  priceCents: number;
  stock: number | null; // null = wird auf Bestellung gefertigt
  listed: boolean; // false = nur per Direktlink erreichbar
}

// Öffentliche Adresse ohne Schrägstrich am Ende, sonst entstehen "//" in den Links.
export function siteUrl(raw = process.env.SITE_URL ?? "http://localhost:3000"): string {
  return raw.replace(/\/$/, "");
}

export function absolute(url: string | null | undefined, base = siteUrl()): string | undefined {
  if (!url) return undefined;
  return /^https?:\/\//.test(url) ? url : `${base}${url}`;
}

// Zeilenumbrüche und Mehrfach-Leerzeichen stören im Suchergebnis; 160 Zeichen ist die übliche Anzeigegrenze.
export function summary(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// schema.org kennt feste URLs für die Verfügbarkeit; freie Texte ignoriert Google.
export function availability(p: Pick<Product, "stock">): string {
  if (p.stock === null) return "https://schema.org/MadeToOrder";
  return p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock";
}

export function productJsonLd(p: Product, brand: string, base = siteUrl()): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.title,
    description: p.description,
    image: p.images.map((u) => absolute(u, base)),
    brand: { "@type": "Brand", name: brand },
    offers: {
      "@type": "Offer",
      priceCurrency: "EUR",
      price: (p.priceCents / 100).toFixed(2), // Punkt als Dezimaltrenner, keine Währungszeichen
      availability: availability(p),
      url: `${base}/shop/${p.id}`,
    },
  };
}

// JSON.stringify escapet "<" nicht. Steht in einem Produkttext "</script>", würde der Browser das
// Script-Tag dort beenden und den Rest als HTML ausführen (XSS). \u003c ist für JSON dasselbe Zeichen.
export function jsonLdScript(data: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Die Tags, die eine Produktseite im <head> braucht.
export function headTags(p: Product, brand: string, base = siteUrl()): string[] {
  const title = `${p.title} · ${brand}`;
  const description = summary(p.description) || p.title;
  const url = `${base}/shop/${p.id}`;
  const image = absolute(p.images[0], base);
  const tags = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    // Canonical: dieselbe Seite ist oft unter mehreren URLs erreichbar (?ref=…); das nennt die gültige.
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(brand)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${url}">`,
    // Ohne Bild nur die kleine Karte, sonst zeigt die Vorschau eine leere Fläche.
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
  ];
  if (image) tags.push(`<meta property="og:image" content="${image}">`);
  // robots.txt verhindert nur das Abrufen, nicht das Indexieren: eine gesperrte, aber verlinkte Seite
  // kann trotzdem im Index landen. Wer eine Seite nicht im Index will, braucht dieses Meta-Tag
  // (und darf die Seite dann NICHT in robots.txt sperren, sonst sieht der Crawler das Tag nie).
  if (!p.listed) tags.push(`<meta name="robots" content="noindex, nofollow">`);
  return tags;
}

export interface Page<T> { items: T[]; total: number; limit: number }
export interface SitemapEntry { url: string; changefreq: string; priority: number }

// fetchPage gibt null zurück, wenn das Backend nicht antwortet. Dann lieber eine kürzere Sitemap
// ausliefern als einen Fehler: die festen Seiten bleiben erreichbar.
export async function buildSitemap(
  staticPaths: string[],
  fetchPage: (page: number) => Promise<Page<{ id: string }> | null>,
  base = siteUrl(),
  maxPages = 20,
): Promise<SitemapEntry[]> {
  const entries: SitemapEntry[] = staticPaths.map((path) => ({
    url: `${base}${path}`,
    changefreq: path === "/shop" ? "daily" : "monthly",
    priority: path === "/" || path === "/shop" ? 1 : 0.3,
  }));
  // Zwei Abbruchbedingungen: "alles gelesen" und eine harte Obergrenze. Ohne die Obergrenze läuft
  // die Schleife endlos, falls die API ein falsches total meldet.
  for (let page = 1; page <= maxPages; page++) {
    const data = await fetchPage(page);
    if (!data) break;
    for (const p of data.items) entries.push({ url: `${base}/shop/${p.id}`, changefreq: "weekly", priority: 0.8 });
    if (page * data.limit >= data.total) break;
  }
  return entries;
}

export function sitemapXml(entries: SitemapEntry[]): string {
  const rows = entries.map((e) =>
    `  <url><loc>${esc(e.url)}</loc><changefreq>${e.changefreq}</changefreq><priority>${e.priority}</priority></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`;
}

export function robotsTxt(disallow: string[], base = siteUrl()): string {
  return ["User-agent: *", "Allow: /", ...disallow.map((p) => `Disallow: ${p}`), `Sitemap: ${base}/sitemap.xml`, ""].join("\n");
}

// ---------------------------------------------------------------- Demo
const BASE = "https://shop.example.com";
const product: Product = {
  id: "42", title: "Mütze", description: `Warm.\n\n  Mit </script><b>Bommel</b>. ${"x".repeat(200)}`,
  images: ["/media/a.jpg", "https://cdn.example.com/b.jpg"], priceCents: 2450, stock: null, listed: false,
};

assert.equal(siteUrl("https://shop.example.com/"), BASE);
assert.equal(absolute("/media/a.jpg", BASE), `${BASE}/media/a.jpg`);
assert.equal(absolute("https://cdn.example.com/b.jpg", BASE), "https://cdn.example.com/b.jpg");
assert.equal(absolute(null, BASE), undefined);
assert.equal(summary(product.description).length, 160);
assert.ok(!summary(product.description).includes("\n"));

const script = jsonLdScript(productJsonLd(product, "Beispielshop", BASE));
assert.equal(script.match(/<\/script>/g)?.length, 1, "nur das eigene End-Tag");
const parsed = JSON.parse(script.slice(script.indexOf(">") + 1, script.lastIndexOf("<")));
assert.equal(parsed.description, product.description, "Escapen ändert den Inhalt nicht");
assert.equal(parsed.offers.price, "24.50");
assert.equal(parsed.offers.availability, "https://schema.org/MadeToOrder");
assert.equal(availability({ stock: 0 }), "https://schema.org/OutOfStock");

const tags = headTags(product, "Beispielshop", BASE);
assert.ok(tags.includes(`<meta name="robots" content="noindex, nofollow">`));
assert.ok(tags.includes(`<meta property="og:image" content="${BASE}/media/a.jpg">`));
assert.ok(!headTags({ ...product, listed: true }, "x", BASE).some((t) => t.includes("noindex")));

// 5 Produkte, 2 pro Seite: drei Abrufe, dann Schluss.
let calls = 0;
const ids = ["a", "b", "c", "d", "e"];
const entries = await buildSitemap(["/", "/shop", "/about"], async (page) => {
  calls++;
  return { items: ids.slice((page - 1) * 2, page * 2).map((id) => ({ id })), total: ids.length, limit: 2 };
}, BASE);
assert.equal(calls, 3);
assert.equal(entries.length, 8);
// Lügt die API beim total, greift die Obergrenze.
let endless = 0;
await buildSitemap([], async () => { endless++; return { items: [{ id: "x" }], total: 1e9, limit: 1 }; }, BASE, 5);
assert.equal(endless, 5);
// Backend weg: feste Seiten bleiben.
assert.equal((await buildSitemap(["/"], async () => null, BASE)).length, 1);
assert.ok(sitemapXml(entries).includes(`<loc>${BASE}/shop/e</loc>`));
assert.ok(robotsTxt(["/admin", "/checkout"], BASE).includes("Disallow: /checkout\nSitemap: https://shop.example.com/sitemap.xml"));

console.log("ok:", tags.length, "Head-Tags,", entries.length, "Sitemap-Einträge");
