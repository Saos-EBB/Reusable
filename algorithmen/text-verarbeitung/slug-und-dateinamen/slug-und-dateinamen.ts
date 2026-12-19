/*
 * Slugs für Dateinamen und URLs (Umlaute, Kürzung, zwei Varianten)
 *
 * Wozu:      Aus beliebigem Text ("Junior Entwickler:in (m/w/d) – Büro Wien") einen Namen machen, der
 *            in Dateinamen und URL-Pfaden gefahrlos ist: nur a-z, 0-9 und Bindestrich.
 * Ablauf:    1. Gemeinsame Normalisierung: klein schreiben, deutsche Umlaute ausschreiben (ä -> ae),
 *               übrige Akzente abwerfen (é -> e), jede Folge anderer Zeichen zu EINEM "-",
 *               Bindestriche an den Rändern weg.
 *            2. fileSlug: zusätzlich auf 40 Zeichen kürzen und danach hängende "-" entfernen.
 *            3. searchSlug: dieselbe Normalisierung OHNE Kürzung (für URL-Pfade und Suchbegriffe).
 *            4. Dateiname aus mehreren Teilen: Slugs + Datum + Stück einer ID, damit er eindeutig bleibt.
 * Herkunft:  eigenes Projekt (privat): lib/slugify.ts; Gegenstück in JS: eigenes Projekt (privat): web/api/_mail.js (ordner)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node slug-und-dateinamen.ts
 * Geprüft:   ja, am 2026-11-15 mit node slug-und-dateinamen.ts und tsc --noEmit --strict
 */

const MAX_FILE_SLUG = 40;

function normalize(text: string): string {
  return text
    .toLowerCase()
    // Umlaute VOR der Akzent-Entfernung: sonst würde aus "ä" ein "a" statt "ae".
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    // NFD zerlegt "é" in "e" + Akzentzeichen; \p{M} (Mark) wirft die Akzentzeichen weg.
    // (Zusatz gegenüber dem Original, dort wurde aus "Café" ein "caf".)
    .normalize('NFD').replace(/\p{M}/gu, '')
    // Positivliste statt Verbotsliste: alles außer a-z0-9 wird zu "-". Damit sind "/", "..", Leerzeichen,
    // Anführungszeichen und Steuerzeichen auf einen Schlag weg. Das "+" fasst Folgen zusammen.
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Für Dateinamen: gekürzt, weil Pfade eine Längengrenze haben und mehrere Slugs aneinandergehängt werden.
// Achtung: das Ergebnis kann leer sein ("???" -> ""). Wer daraus allein einen Dateinamen baut,
// braucht einen Ersatzwert oder hängt wie unten eine ID an.
function fileSlug(text: string): string {
  const slug = normalize(text);
  // Nach dem Abschneiden kann wieder ein "-" am Ende stehen ("...-entwickler-" bei Schnitt an Wortgrenze).
  return slug.length > MAX_FILE_SLUG ? slug.slice(0, MAX_FILE_SLUG).replace(/-+$/, '') : slug;
}

// Für URL-Pfade und Suchbegriffe: NICHT kürzen. Die 40 Zeichen sind eine Rücksicht aufs Dateisystem;
// in einer Such-URL würde derselbe Schnitt den Suchbegriff still verändern. Deshalb zwei Funktionen
// statt eines optionalen Parameters, den man beim Aufruf vergisst.
function searchSlug(text: string): string {
  return normalize(text);
}

// Mehrere Teile: "_" trennt die Teile (kommt in Slugs nie vor, lässt sich also wieder zerlegen),
// das ID-Stück macht den Namen eindeutig, auch wenn zwei Titel nach dem Kürzen gleich aussehen.
function fileBasename(item: { title: string; owner: string; date: string; id: string }): string {
  return `${fileSlug(item.title)}_${fileSlug(item.owner)}_${item.date.slice(0, 10)}_${item.id.slice(0, 8)}`;
}

// --- Demo ---
function expectEqual(actual: string, expected: string): void {
  if (actual !== expected) throw new Error(`erwartet "${expected}", bekommen "${actual}"`);
}

expectEqual(searchSlug('Tante Bär'), 'tante-baer');
expectEqual(searchSlug('  Größe & Maß: Übersicht!  '), 'groesse-mass-uebersicht');
expectEqual(searchSlug('Café Crème'), 'cafe-creme');
expectEqual(searchSlug('../../etc/passwd'), 'etc-passwd'); // kein Ausbruch aus dem Zielordner möglich
expectEqual(searchSlug('???'), '');

const long = 'Junior Fullstack JavaScript TypeScript Entwickler';
expectEqual(searchSlug(long), 'junior-fullstack-javascript-typescript-entwickler'); // ungekürzt
expectEqual(fileSlug(long), 'junior-fullstack-javascript-typescript-e');
expectEqual(String(fileSlug(long).length), '40');
// Schnitt fällt genau auf einen Bindestrich: der hängende Strich muss weg.
expectEqual(fileSlug('a'.repeat(39) + ' bcd'), 'a'.repeat(39));

expectEqual(
  fileBasename({ title: 'Büro-Assistenz (m/w/d)', owner: 'Muster GmbH', date: '2026-11-15T08:00:00Z', id: '0123456789abcdef' }),
  'buero-assistenz-m-w-d_muster-gmbh_2026-11-15_01234567',
);
console.log('ok');
