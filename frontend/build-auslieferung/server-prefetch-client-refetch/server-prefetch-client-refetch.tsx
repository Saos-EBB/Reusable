/*
Server Component lädt vor, Client-Ansicht übernimmt und lädt nach (Next.js App Router)

Wozu:      Die Liste steht schon im ausgelieferten HTML (SEO, kein Ladekreisel), bleibt aber eine
           interaktive Client-Ansicht mit Filtern. Der Server holt nur öffentliche Daten und cacht sie
           kurz; alles Persönliche (Login, frischer Bestand) lädt der Browser danach selbst.
Ablauf:    1. `page.tsx` (Server): Filter aus `searchParams` lesen, nur bekannte Schlüssel übernehmen.
           2. Daten mit `fetch(..., { next: { revalidate } })` holen; bei Fehler null.
           3. Daten als `initial` und die Abfrage als `initialQuery` an die Client-Komponente geben.
           4. `ListView.tsx` (Client): `useState(initial)` zeigt sofort etwas an.
           5. Der Effekt überspringt den ersten Abruf, wenn die URL-Abfrage noch `initialQuery` ist.
           6. Jede Filteränderung ändert die URL, der Effekt lädt neu; alte Antworten werden verworfen.
Herkunft:  eigenes Projekt (privat): frontend/app/(app)/shop/page.tsx, frontend/app/(app)/shop/ShopView.tsx,
           frontend/app/(app)/shop/[id]/page.tsx, frontend/lib/server-api.ts
Braucht:   next 16, react 19
Starten:   Die zwei Abschnitte in app/items/page.tsx und app/items/ListView.tsx legen ("use client" muss
           in der Client-Datei in Zeile 1 stehen), dann `npx next dev`.
Geprüft:   syntax, am 2026-11-15 mit tsc --noEmit --strict --jsx preserve gegen next 16 / react 19 (nicht in einer laufenden App)
*/
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

interface ItemPage { items: { id: string; title: string }[]; total: number }

// =================================================================== app/items/page.tsx (Server)
const backend = process.env.BACKEND_INTERNAL_URL ?? "http://localhost:4000";

// null bei jedem Fehler: die Seite rendert dann leer und der Browser lädt selbst.
async function serverGet<T>(path: string, revalidate = 60): Promise<T | null> {
  try {
    // revalidate: so viele Sekunden teilen sich alle Besucher dieselbe Antwort. Darum hier nie
    // etwas Persönliches abrufen und keine Cookies mitschicken.
    const res = await fetch(`${backend}${path}`, { next: { revalidate } });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const FILTER_KEYS = ["category", "sort", "page"] as const;

// Export in Next: default. `searchParams` ist seit Next 15 ein Promise.
export async function ItemsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  // Nur bekannte Schlüssel: sonst erzeugt jeder Tracking-Parameter (?utm_…) einen eigenen Cache-Eintrag,
  // und die Abfrage wäre nicht mehr mit der des Clients vergleichbar.
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = sp[key];
    if (typeof value === "string" && value) query.set(key, value);
  }
  const initial = await serverGet<ItemPage>(`/items?${query}`, 30);
  return <ListView initial={initial} initialQuery={query.toString()} />;
}

// =================================================================== app/items/ListView.tsx (Client)
// "use client"   <- gehört hier als erste Zeile der eigenen Datei hin

export function ListView(props: { initial: ItemPage | null; initialQuery: string }) {
  // useSearchParams braucht eine Suspense-Grenze, sonst fällt die ganze Seite beim Build aus dem
  // statischen Rendern.
  return (
    <Suspense fallback={null}>
      <List {...props} />
    </Suspense>
  );
}

function List({ initial, initialQuery }: { initial: ItemPage | null; initialQuery: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [data, setData] = useState<ItemPage | null>(initial);
  // Welche Abfrage zuletzt beantwortet wurde. Weicht sie von der URL ab, läuft gerade ein Abruf.
  const [loadedQuery, setLoadedQuery] = useState<string | null>(initial ? initialQuery : null);
  const skipFirst = useRef(initial !== null);

  // Die URL ist die einzige Quelle für die Filter: Zurück-Taste und geteilte Links funktionieren von selbst.
  // Gleiche Schlüsselreihenfolge wie auf dem Server, sonst passt der Vergleich mit initialQuery nicht.
  const current = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) current.set(key, value);
  }
  const query = current.toString();
  const loading = loadedQuery !== query;

  useEffect(() => {
    // Der Server hat genau diese Abfrage schon geliefert: ersten Abruf sparen.
    const skip = skipFirst.current && query === initialQuery;
    skipFirst.current = false; // gilt nur einmal, auch wenn nicht übersprungen wurde
    if (skip) return;
    let cancelled = false; // schnelle Filterwechsel: eine alte, späte Antwort darf die neue nicht überschreiben
    fetch(`/api/items?${query}`, { credentials: "include" })
      .then((res) => (res.ok ? (res.json() as Promise<ItemPage>) : Promise.reject(new Error(String(res.status)))))
      .then((next) => { if (!cancelled) setData(next); })
      .catch(() => { /* alte Daten stehen lassen */ })
      .finally(() => { if (!cancelled) setLoadedQuery(query); });
    return () => { cancelled = true; };
  }, [query, initialQuery]);

  function setFilter(key: (typeof FILTER_KEYS)[number], value: string) {
    const next = new URLSearchParams(query);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "page") next.delete("page"); // neuer Filter beginnt wieder auf Seite 1
    const qs = next.toString();
    // replace statt push: nicht jeder Filterklick soll ein Eintrag im Verlauf werden.
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  return (
    <section aria-busy={loading}>
      <button onClick={() => setFilter("category", "hats")}>Mützen</button>
      <button onClick={() => setFilter("category", "")}>Alle</button>
      <ul style={{ opacity: loading ? 0.5 : 1 }}>
        {data?.items.map((item) => <li key={item.id}>{item.title}</li>)}
      </ul>
    </section>
  );
}
