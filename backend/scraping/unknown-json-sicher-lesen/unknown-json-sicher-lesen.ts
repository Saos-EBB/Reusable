/*
 * Fremdes JSON als `unknown` lesen: readPath, asString, asNumber, asArray, firstText
 *
 * Wozu:      Antworten fremder Schnittstellen (Portale, eingebettete Seitendaten) ändern sich ohne Ankündigung.
 *            Statt sie per `as any` oder `as PortalResponse` zu casten (der Compiler glaubt dann ein Feld, das es
 *            vielleicht nicht gibt, und es knallt irgendwo später), bleiben sie `unknown` und werden nur über
 *            kleine Leser angefasst, die bei jedem Loch `undefined` liefern statt zu werfen.
 * Ablauf:    1. `JSON.parse`-Ergebnis als `unknown` halten.
 *            2. Mit `readPath(daten, 'a', 'b', 0)` hineingehen; fehlt ein Zwischenschritt -> `undefined`.
 *            3. Am Ziel den Typ mit `asString` / `asNumber` / `asArray` feststellen (falscher Typ -> `undefined` bzw. []).
 *            4. Für "Feld A, sonst Feld B" `firstText(...)` nehmen: erster nicht-leerer String.
 *            5. Erst das fertige, eigene Objekt hat einen festen Typ; Pflichtfelder dort einmal prüfen.
 * Herkunft:  eigenes Projekt (privat): lib/json-read.ts, test/json-read.test.ts, Nutzung in scrapers/*.ts
 * Braucht:   nichts (geprüft mit Node 22)
 * Starten:   node unknown-json-sicher-lesen.ts
 * Geprüft:   ja, am 2026-11-15 mit node unknown-json-sicher-lesen.ts und tsc --noEmit --strict
 */

import assert from "node:assert/strict";

/** Geht Schlüssel für Schlüssel in die Tiefe. Zahlen sind Array-Indizes. */
export function readPath(value: unknown, ...keys: (string | number)[]): unknown {
  let current = value;
  for (const key of keys) {
    // `typeof null === 'object'`, deshalb null eigens abfangen. Arrays sind Objekte und laufen mit durch.
    if (current === null || typeof current !== "object") return undefined;
    // Der einzige Cast der Datei, und er behauptet nichts über den Inhalt: das Ergebnis ist wieder unknown.
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  // NaN und Infinity haben `typeof 'number'`, sind aber als Gehalt, Anzahl oder Id unbrauchbar.
  // Bewusst KEINE Umwandlung von "5": wer Zahlen als Text erwartet, liest asString und parst selbst.
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Leeres Array statt undefined: so kann der Aufrufer ohne Prüfung `for … of` darüber laufen. */
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Erster nicht-leerer String unter den Kandidaten. Nur-Leerzeichen zählt als leer; zurück kommt der Text ungetrimmt. */
export function firstText(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    const text = asString(candidate);
    if (text !== undefined && text.trim() !== "") return text;
  }
  return undefined;
}

// ---------------------------------------------------------------- Demo
// So sieht ein Adapter aus: unknown hinein, eigener fester Typ heraus.
type Listing = { title: string; company?: string; city?: string; salary?: number };

function toListings(payload: unknown): Listing[] {
  const listings: Listing[] = [];
  for (const item of asArray(readPath(payload, "data", "results"))) {
    // Das Portal nennt den Titel je nach Version unterschiedlich.
    const title = firstText(readPath(item, "title"), readPath(item, "name"));
    if (!title) continue; // Pflichtfeld fehlt: Eintrag auslassen statt mit undefined weiterzureichen
    listings.push({
      title,
      company: firstText(readPath(item, "company", "name"), readPath(item, "employer")),
      city: asString(readPath(item, "locations", 0, "city")),
      salary: asNumber(readPath(item, "salary", "min")),
    });
  }
  return listings;
}

const data: unknown = { a: { b: [{ c: "hit" }] } };
assert.equal(readPath(data, "a", "b", 0, "c"), "hit");
assert.equal(readPath(data, "a", "missing", "c"), undefined);
assert.equal(readPath(null, "a"), undefined);
assert.equal(readPath("text", "length", "x"), undefined, "in Primitive wird nicht hineingegriffen");

assert.equal(asString(5), undefined);
assert.equal(asNumber(5), 5);
assert.equal(asNumber(Number.NaN), undefined);
assert.equal(asNumber("5"), undefined);
assert.deepEqual(asArray("kein Array"), []);
assert.equal(firstText(undefined, "", "  ", "Wien", "Linz"), "Wien");
assert.equal(firstText(undefined, 5), undefined);

const payload: unknown = JSON.parse(`{"data":{"results":[
  {"title":"Developer","company":{"name":"ACME"},"locations":[{"city":"Wien"}],"salary":{"min":3000}},
  {"name":"Tester","employer":"Beta","locations":[],"salary":{"min":"viel"}},
  {"title":"   "},
  null
]}}`);
assert.deepEqual(toListings(payload), [
  { title: "Developer", company: "ACME", city: "Wien", salary: 3000 },
  { title: "Tester", company: "Beta", city: undefined, salary: undefined },
]);
assert.deepEqual(toListings({ error: "maintenance" }), [], "ganz andere Antwort: leere Liste, kein Absturz");
console.log("ok: readPath, Typ-Leser, firstText und der Beispiel-Adapter");
