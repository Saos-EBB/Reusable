/*
SEO in Next.js (App Router): Metadaten, Open Graph, JSON-LD, Sitemap, robots

Wozu:      Next.js erzeugt die Tags im <head> aus Rückgabewerten statt aus handgeschriebenem HTML.
           Diese Datei zeigt alle fünf Stellen, an denen man dafür etwas exportiert. In einem echten
           Projekt sind es fünf Dateien; die Abschnitte nennen jeweils den Pfad, an dem sie liegen müssen.
Ablauf:    1. app/layout.tsx: `metadataBase` setzen, damit relative URLs in den Metadaten absolut werden.
           2. app/shop/[id]/page.tsx: `generateMetadata` liefert Titel, Beschreibung, Canonical, Open Graph,
              Twitter-Karte; nicht gelistete Seiten bekommen `robots: { index: false }`.
           3. Dieselbe Seite gibt ein <script type="application/ld+json"> mit schema.org-Product aus.
           4. app/about/layout.tsx: Metadaten für eine Seite, die selbst "use client" ist.
           5. app/sitemap.ts und app/robots.ts: Next macht daraus /sitemap.xml und /robots.txt.
Herkunft:  eigenes Projekt (privat): frontend/app/layout.tsx, frontend/app/(app)/shop/[id]/page.tsx,
           frontend/app/(app)/about/layout.tsx, frontend/app/sitemap.ts, frontend/app/robots.ts,
           frontend/lib/server-api.ts; b2b-cv: app/layout.tsx (Titel-Template; laut Inventur, nicht gegengelesen)
Braucht:   next 16, react 19
Starten:   Abschnitte in die genannten Pfade einer Next-App verteilen, dann `npx next dev`.
           In dieser Sammeldatei heißen die Exporte anders als in Next verlangt (z. B. `rootMetadata`
           statt `generateMetadata`), weil eine Datei nicht zweimal denselben Namen exportieren kann.
Geprüft:   syntax, am 2026-11-15 mit tsc --noEmit --strict --jsx preserve gegen next 16 / react 19 (nicht in einer laufenden App)
*/
import type { Metadata, MetadataRoute } from "next";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";

// ------------------------------------------------------------ gemeinsame Helfer (lib/server-api.ts)
interface Product {
  id: string; title: string; description: string; images: string[];
  priceCents: number; stock: number | null; listed: boolean;
}
interface ProductPage { items: { id: string }[]; total: number; limit: number }

const BRAND = "Beispielshop";
// Server-seitige Adresse des Backends (im Container-Netz), nicht die öffentliche.
const backend = process.env.BACKEND_INTERNAL_URL ?? "http://localhost:4000";
const siteUrl = () => (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const absolute = (url?: string | null) => (!url ? undefined : url.startsWith("http") ? url : `${siteUrl()}${url}`);

// null bei 404 oder totem Backend. `next.revalidate` cacht die Antwort so viele Sekunden.
async function serverGet<T>(path: string, revalidate = 60): Promise<T | null> {
  try {
    const res = await fetch(`${backend}${path}`, { next: { revalidate } });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

function summary(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}

// ------------------------------------------------------------ app/layout.tsx  (Export: generateMetadata)
export function rootMetadata(): Metadata {
  return {
    // Ohne metadataBase bricht der Build bei relativen og:image-Pfaden ab bzw. nimmt localhost.
    metadataBase: new URL(siteUrl()),
    // Unterseiten setzen nur `title: "Über mich"`, das Template hängt den Markennamen an.
    title: { default: BRAND, template: `%s · ${BRAND}` },
  };
}

// ------------------------------------------------------------ app/shop/[id]/page.tsx
// generateMetadata und die Seite brauchen dasselbe Produkt. React.cache sorgt dafür, dass pro
// Anfrage nur einmal geladen wird.
const getProduct = cache((id: string) => serverGet<Product>(`/products/${encodeURIComponent(id)}`));

// Export in Next: generateMetadata. `params` ist seit Next 15 ein Promise.
export async function productMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const product = await getProduct(id);
  if (!product) return {}; // Titel kommt dann aus dem Root-Layout
  const description = summary(product.description) || product.title;
  const image = absolute(product.images[0]);
  return {
    title: product.title,
    description,
    alternates: { canonical: `/shop/${id}` }, // relativ, metadataBase ergänzt
    openGraph: {
      title: product.title, description, type: "website", siteName: BRAND, url: `/shop/${id}`,
      images: image ? [{ url: image }] : undefined,
    },
    twitter: { card: image ? "summary_large_image" : "summary", title: product.title, description },
    // robots.txt steuert nur das Crawlen. Was nicht in den Index soll, braucht noindex im HTML.
    ...(product.listed ? {} : { robots: { index: false, follow: false } }),
  };
}

function availability(p: Product): string {
  if (p.stock === null) return "https://schema.org/MadeToOrder";
  return p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock";
}

// Export in Next: default
export async function ProductPageRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = await getProduct(id);
  if (!product) notFound();

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.title,
    description: product.description,
    image: product.images.map((u) => absolute(u)),
    brand: { "@type": "Brand", name: BRAND },
    offers: {
      "@type": "Offer", priceCurrency: "EUR", price: (product.priceCents / 100).toFixed(2),
      availability: availability(product), url: `${siteUrl()}/shop/${product.id}`,
    },
  };

  return (
    <>
      {/* React escapet Text in <script> nicht, darum dangerouslySetInnerHTML. JSON.stringify lässt "<"
          stehen: ein "</script>" im Produkttext würde das Tag beenden. < ist dasselbe Zeichen in JSON. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      <h1>{product.title}</h1>
    </>
  );
}

// ------------------------------------------------------------ app/about/layout.tsx
// Eine Datei mit "use client" darf keine Metadaten exportieren. Ausweg: ein Layout daneben, das
// nur die Metadaten trägt und die Kinder unverändert durchreicht.
export const aboutMetadata: Metadata = {
  title: "Über mich",
  description: "Wer hinter dem Shop steht.",
  alternates: { canonical: "/about" },
};

export function AboutLayout({ children }: { children: ReactNode }) {
  return children;
}

// ------------------------------------------------------------ app/sitemap.ts
// Die Sitemap wird höchstens einmal pro Stunde neu gebaut (Export muss `revalidate` heißen).
export const revalidate = 3600;

// Export in Next: default
export async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const entries: MetadataRoute.Sitemap = ["/", "/shop", "/about"].map((path) => ({
    url: `${base}${path}`,
    changeFrequency: path === "/shop" ? "daily" : "monthly",
    priority: path === "/about" ? 0.3 : 1,
  }));
  // Obergrenze UND "alles gelesen": ein falsches total darf keine Endlosschleife auslösen.
  for (let page = 1; page <= 20; page++) {
    const data = await serverGet<ProductPage>(`/products?limit=60&page=${page}`, 3600);
    if (!data) break;
    for (const p of data.items) entries.push({ url: `${base}/shop/${p.id}`, changeFrequency: "weekly", priority: 0.8 });
    if (page * data.limit >= data.total) break;
  }
  return entries;
}

// ------------------------------------------------------------ app/robots.ts  (Export: default)
// Gegenstück für Apps, deren Pfade niemand sehen soll (versteckte Bereiche, Admin unter eigenem Namen): eine
// Sperrliste zählt sie in der öffentlichen robots.txt auf. Dann umgekehrt nur Öffentliches erlauben:
//   rules: { userAgent: "*", allow: ["/$", "/login", "/impressum", "/datenschutz"], disallow: "/" }
// "/$" = nur die Startseite (Google und Bing kennen "$", die längste passende Regel gewinnt).
// So in myWebLib S4 (app/robots.ts), Ausgabe mit `next dev` geprüft am 2026-12-03.
export function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/login", "/shop/cart", "/shop/checkout"] },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
