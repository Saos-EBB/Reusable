/*
 * Eigene Texte eines Mandanten zur Laufzeit über typisierte Standardtexte legen
 *
 * Wozu:      Ein Produkt bringt typisierte Standardtexte je Sprache mit (de.ts, en.ts, siehe Eintrag
 *            i18n-typisierte-woerterbuecher). Ein Kunde will einzelne davon ändern ("Jetzt kaufen" →
 *            "In den Korb"), ohne Code: in seiner Konfiguration als flache Liste
 *            { "shop.buy": "In den Korb" }. Die Standardtexte bleiben die einzige Quelle für Schlüssel
 *            und Typ; die Konfiguration darf nur vorhandene Texte ersetzen, nie neue erfinden.
 * Ablauf:    1. Schlüssel "bereich.name": am ersten Punkt trennen (Bereich vorn, Name dahinter).
 *            2. Nur übernehmen, was es in den Standardtexten gibt (Object.hasOwn, damit "__proto__",
 *               "constructor" & Co. nichts treffen) und was ein String ist.
 *            3. Unbekannte oder kaputte Schlüssel still überspringen: Ein alter Eintrag nach einem Umbau
 *               der Texte soll die Seite nicht kaputt machen.
 *            4. Nur geänderte Bereiche kopieren; das Original bleibt unverändert, ohne Änderungen kommt
 *               dasselbe Objekt zurück.
 * Herkunft:  myWebLib: skeletons/s3-shop/frontend/lib/i18n/merge.ts (und lib/site/site.test.ts)
 * Braucht:   nichts. Ohne Imports, damit node die Datei direkt laden kann.
 * Starten:   node standardtexte-ueberschreiben.ts (Node >= 22.6; davor --experimental-strip-types)
 * Geprüft:   ja, am 2026-12-02 mit node standardtexte-ueberschreiben.ts (Node 22) und tsc --strict.
 *
 * Fallstrick: Kommen die Texte des Kunden ins HTML, gilt für sie dasselbe wie für jeden fremden Text:
 * escapen bzw. als Textknoten setzen. Erlaubt ist hier nur, WELCHER Text steht, nicht Markup.
 */

type Texts = { [section: string]: { [key: string]: string } };

export function applyTexts<T extends Texts>(base: T, overrides?: Record<string, unknown>): T {
  if (!overrides) return base;
  const out: Texts = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const dot = key.indexOf(".");
    const section = key.slice(0, dot);
    const name = key.slice(dot + 1);
    // dot < 1: kein Punkt oder Punkt ganz vorn (".x") → kein gültiger Schlüssel
    if (dot < 1 || typeof value !== "string" || !Object.hasOwn(base, section) || !Object.hasOwn(base[section], name)) continue;
    // Bereich erst beim ersten Treffer kopieren (copy on write), die Standardtexte nie verändern.
    if (out[section] === base[section]) out[section] = { ...base[section] };
    out[section][name] = value;
  }
  return out as T;
}

// ── Demo ─────────────────────────────────────────────────────────────────────
import assert from "node:assert/strict";

const de = {
  nav: { home: "Start", footerMade: "Gemacht mit Sorgfalt" },
  shop: { buy: "Jetzt kaufen", heroTitle: "Willkommen" },
};
// Der Typ kommt aus den Standardtexten: Jede andere Sprache muss dieselben Schlüssel haben.
type Dict = typeof de;

// Kommt z. B. aus der Kunden-Konfiguration (JSON), also ungeprüft.
const fromConfig: Record<string, unknown> = {
  "shop.buy": "In den Korb",
  "nav.footerMade": "Handgemacht",
  "shop.gibtsNicht": "x", // alter Schlüssel nach einem Umbau
  kaputt: "y", // ohne Bereich
  ".x": "z", // leerer Bereich
  "shop.heroTitle": 42, // kein String
  "__proto__.polluted": "!", // Prototyp-Angriff
};

const t: Dict = applyTexts(de, fromConfig);
assert.equal(t.shop.buy, "In den Korb");
assert.equal(t.nav.footerMade, "Handgemacht");
assert.equal(t.shop.heroTitle, "Willkommen");
assert.equal(t.nav.home, "Start");
assert.equal("gibtsNicht" in t.shop, false);
assert.equal(({} as Record<string, unknown>).polluted, undefined);
assert.equal(de.shop.buy, "Jetzt kaufen"); // Original unverändert
assert.equal(applyTexts(de, undefined), de); // ohne Änderungen dasselbe Objekt
assert.equal(applyTexts(de, { "shop.buy": "Neu" }).nav, de.nav); // unberührte Bereiche nicht kopiert
console.log("alle Prüfungen bestanden");
