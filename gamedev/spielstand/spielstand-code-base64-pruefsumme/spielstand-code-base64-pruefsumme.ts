/*
 * Spielstand als kopierbarer Code: kompaktes JSON, Base64, Prüfsumme, Versionsfeld
 *
 * Wozu:      Ein Spiel ohne Server soll den Stand auf ein anderes Gerät mitnehmen können: als Text, den man kopiert,
 *            verschickt oder abtippt. Die Prüfsumme fängt Tippfehler und abgeschnittene Codes ab, das Versionsfeld
 *            Codes aus einem anderen Format. Ausdrücklich KEIN Schutz gegen Schummeln: jeder kann den Code dekodieren.
 * Ablauf:    Export: 1. Stand mit kurzen Feldnamen als JSON schreiben (Version als Feld `v`).
 *                    2. JSON -> UTF-8-Bytes -> Base64.
 *                    3. Prüfsumme über den Base64-Text rechnen und als 4 Hex-Zeichen anhängen.
 *            Import: 1. Allen Leerraum entfernen (Zeilenumbrüche vom Kopieren aus Mail oder Chat).
 *                    2. Letzte 4 Zeichen abtrennen, Prüfsumme vergleichen.
 *                    3. Base64 -> JSON parsen, Version prüfen.
 *                    4. Bis hier wurde nichts verändert: erst prüfen (`checkCode`), dann Rückfrage, dann ersetzen.
 *                    5. Die gelesenen Daten durch dieselbe Säuberung schicken wie einen geladenen Stand.
 * Herkunft:  AoeGrinder: src/ui/saveCode.ts, src/ui/confirm.ts (Rückfrage als Promise<boolean>)
 * Braucht:   nichts (btoa/atob/TextEncoder gibt es im Browser und in Node ab 16). Geprüft mit node v22.
 * Starten:   node spielstand-code-base64-pruefsumme.ts
 * Geprüft:   ja, am 2026-11-16 mit node v22 (Demo mit Assertions) und tsc --noEmit --strict
 */

type Item = { kind: string; rarity: number };
type Save = { dust: number; unlocked: string[]; items: Item[]; name: string };

const FORMAT = { version: 1, checkLen: 4 };

// Prüfsumme: Polynom-Hash modulo 65521 (größte Primzahl unter 2^16), passt in genau 4 Hex-Zeichen.
// Das Modulo in jedem Schritt hält die Zahl klein; ohne es verliert JavaScript ab 2^53 Genauigkeit.
// Sie rechnet über den Base64-Text, nicht über das JSON: so lässt sie sich prüfen, BEVOR irgendetwas dekodiert wird.
function checksum(s: string): string {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 65521;
  return h.toString(16).padStart(FORMAT.checkLen, '0');
}

// btoa kann nur Zeichen bis 255 ("Latin-1"). Ein Umlaut geht noch, ein Emoji oder "€" wirft InvalidCharacterError.
// Deshalb erst nach UTF-8-Bytes wandeln und jedes Byte als ein Zeichen an btoa geben.
// In Stücken, weil String.fromCharCode(...bytes) bei großen Ständen das Argument-Limit sprengt (RangeError).
function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function fromBase64(b64: string): string {
  // fatal: kaputte Bytefolgen werfen, statt still zu Ersatzzeichen zu werden.
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
}

export function exportCode(save: Save): string {
  // Kurze Feldnamen: der Code wird von Hand kopiert, jedes Zeichen zählt. Items als Arrays statt Objekte spart noch mehr.
  const data = { v: FORMAT.version, d: save.dust, u: save.unlocked, i: save.items.map(it => [it.kind, it.rarity]), n: save.name };
  const b64 = toBase64(JSON.stringify(data));
  return b64 + checksum(b64);
}

type CheckResult = { ok: true; save: Save } | { ok: false; error: string };

// Nur prüfen und lesen, nichts verändern. Die Oberfläche ruft das schon beim Einfügen auf und zeigt die Meldung.
export function checkCode(code: string): CheckResult {
  const s = String(code).replace(/\s+/g, '');
  if (s.length <= FORMAT.checkLen) return { ok: false, error: 'Code zu kurz' };
  const b64 = s.slice(0, -FORMAT.checkLen);
  if (checksum(b64) !== s.slice(-FORMAT.checkLen).toLowerCase()) return { ok: false, error: 'Prüfsumme stimmt nicht (Tippfehler oder unvollständig kopiert)' };
  let data: any;
  try { data = JSON.parse(fromBase64(b64)); } catch { return { ok: false, error: 'Code ist beschädigt' }; }
  // Version NACH der Prüfsumme: so heißt "falsche Version" wirklich "anderes Format" und nicht "vertippt".
  if (data?.v !== FORMAT.version) return { ok: false, error: `Code hat Version ${data?.v ?? '?'}, erwartet ${FORMAT.version}` };
  return { ok: true, save: sanitize(data) };
}

// Die Daten kommen von außen: nichts ungeprüft übernehmen. In einem echten Spiel ist das DIESELBE Funktion, die auch
// den Stand aus dem Speicher säubert (siehe Eintrag spielstand-saeubern-backup-schema), nicht eine zweite Fassung.
function sanitize(data: any): Save {
  const count = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
  const items: Item[] = [];
  for (const raw of Array.isArray(data.i) ? data.i : []) {
    // Zwei Formate nebeneinander: neu als Array [kind, rarity], älter als Objekt {k, r}. Alte Codes bleiben gültig,
    // solange man sie am Aufbau erkennt; erst wenn das nicht mehr geht, die Version erhöhen.
    const [kind, rarity] = Array.isArray(raw) ? raw : [raw?.k, raw?.r];
    if (typeof kind === 'string') items.push({ kind, rarity: count(rarity) });
  }
  return {
    dust: count(data.d),
    unlocked: Array.isArray(data.u) ? data.u.filter((x: unknown) => typeof x === 'string') : [],   // fehlt in alten Codes -> leer
    items,
    name: typeof data.n === 'string' ? data.n : '',
  };
}

// Ersetzen erst nach Rückfrage. `confirm` ist eine Funktion, die ein Promise<boolean> liefert (eigenes Fenster im
// Spiel-Look statt window.confirm). Dort gehört der Fokus auf "Abbrechen", damit Enter nichts überschreibt.
export async function importCode(code: string, current: Save, confirm: () => Promise<boolean>): Promise<{ replaced: boolean; error?: string }> {
  const result = checkCode(code);
  if (!result.ok) return { replaced: false, error: result.error };
  if (!await confirm()) return { replaced: false };
  Object.assign(current, result.save);   // dasselbe Objekt behalten: andere Module halten Verweise darauf
  return { replaced: true };
}

// ---------------------------------------------------------------- Demo
import assert from 'node:assert/strict';

const save: Save = { dust: 1234, unlocked: ['frost', 'fire'], items: [{ kind: 'staff', rarity: 3 }], name: 'Jörg ❄ €' };
const code = exportCode(save);

const back = checkCode(code);
assert.ok(back.ok);
assert.deepEqual(back.save, save);                                   // Umlaut, Emoji und Euro überleben

// Leerraum und Großschreibung der Prüfsumme stören nicht.
const wrapped = code.slice(0, 20) + '\n  ' + code.slice(20, -4) + ' ' + code.slice(-4).toUpperCase();
assert.ok(checkCode(wrapped).ok);

// Ein vertipptes Zeichen fällt auf.
const typo = code.slice(0, 5) + (code[5] === 'A' ? 'B' : 'A') + code.slice(6);
assert.deepEqual(checkCode(typo), { ok: false, error: 'Prüfsumme stimmt nicht (Tippfehler oder unvollständig kopiert)' });
assert.equal((checkCode('ab') as { error: string }).error, 'Code zu kurz');

// Fremde Version: gültige Prüfsumme, aber anderes Format.
const v2 = toBase64(JSON.stringify({ v: 2 }));
assert.match((checkCode(v2 + checksum(v2)) as { error: string }).error, /Version 2/);

// Altes Format (Items als Objekte, Feld u fehlt) wird noch gelesen.
const old = toBase64(JSON.stringify({ v: 1, d: 5, i: [{ k: 'wand', r: 2 }] }));
const oldResult = checkCode(old + checksum(old));
assert.ok(oldResult.ok);
assert.deepEqual(oldResult.save, { dust: 5, unlocked: [], items: [{ kind: 'wand', rarity: 2 }], name: '' });

// Großer Stand: die stückweise Umwandlung hält auch 300 000 Bytes aus.
assert.ok(checkCode(exportCode({ ...save, name: 'x'.repeat(300_000) })).ok);

// (In einer async-Funktion statt Top-Level-await, damit die Datei auch als CommonJS-Modul übersetzt.)
async function confirmDemo() {
  // Rückfrage: bei "nein" bleibt der Stand unberührt, bei "ja" wird er ersetzt (dasselbe Objekt).
  const current: Save = { dust: 1, unlocked: [], items: [], name: 'alt' };
  assert.deepEqual(await importCode(code, current, async () => false), { replaced: false });
  assert.equal(current.name, 'alt');
  assert.deepEqual(await importCode(code, current, async () => true), { replaced: true });
  assert.deepEqual(current, save);

  console.log(`demo ok: Code mit ${code.length} Zeichen, Prüfsumme ${code.slice(-4)}`);
}
confirmDemo();
