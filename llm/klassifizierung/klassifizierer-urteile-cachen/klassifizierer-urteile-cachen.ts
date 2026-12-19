/*
 * Modell-Urteile pro Eingabe dauerhaft cachen, Fehlschläge nicht
 *
 * Wozu:      Ein Abgleich läuft regelmäßig über dieselben Mails. Ohne Cache würde jede Mail bei
 *            jedem Lauf neu durchs Modell geschickt (Sekunden pro Stück, und das Urteil kann
 *            kippen). Jedes Urteil wird deshalb einmal gefällt und in einer JSON-Datei abgelegt.
 * Ablauf:    1. Schlüssel aus Datum, Absender und Betreff bilden (ohne Mailtext).
 *            2. Cache-Datei beim ersten Zugriff lesen (Lazy-Promise). Treffer → fertig.
 *            3. Sonst: Modell-Server einmal pro Lauf bereit machen (Lazy-Promise). Nicht
 *               erreichbar → null für alle neuen Mails dieses Laufs.
 *            4. Zitierte Vorgänger-Mail abschneiden, Text kappen, Modell fragen.
 *            5. Urteil → in den Cache schreiben (temp-Datei + rename). Kein Urteil → null,
 *               NICHT cachen: der nächste Lauf versucht es erneut.
 * Herkunft:  eigenes Projekt (privat): lib/reply-kind-jev.ts, lib/nimble-client.ts
 * Braucht:   node:fs/promises; ein Klassifizierer hinter einem OpenAI-kompatiblen Server; Node 22
 * Starten:   node klassifizierer-urteile-cachen.ts
 * Geprüft:   ja, am 2026-11-16 mit node klassifizierer-urteile-cachen.ts (und tsc --noEmit --strict)
 *            gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions antwortet;
 *            kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type ReplyKind = 'rejection' | 'invitation' | 'receipt' | 'other';
export interface Mail { date: Date; from: string; subject: string }
// null = kein Urteil. Der Aufrufer zählt solche Mails als "offen" und zeigt sie so an.
export type Classifier = (mail: Mail, text: string) => Promise<ReplyKind | null>;
type Ask = (prompt: string) => Promise<string>;

const CODES: Record<string, ReplyKind> = { A: 'rejection', B: 'invitation', C: 'receipt', D: 'other' };
const CONTEXT_CHARS = 1500;

// Was eine Mail eindeutig macht, OHNE ihren Text zu speichern: Die Cache-Datei enthält damit
// nichts Privates aus dem Inhalt und bleibt klein.
export const mailKey = (m: Mail) => `${m.date.toISOString()}|${m.from}|${m.subject}`;

// Antworten zitieren die eigene Mail darunter. Bleibt sie drin, bewertet das Modell den eigenen
// Text mit ("ich bewerbe mich ..." → hält die Absage für eine Bewerbung).
export function stripQuoted(text: string): string {
  const cut = text.search(/^\s*(>|-{2,}\s*(Original|Ursprüngliche)|(Von|From):\s|Am .{5,80}schrieb|On .{5,80}wrote)/im);
  return (cut >= 0 ? text.slice(0, cut) : text).replace(/\s+/g, ' ').trim();
}

// Nur "Datei fehlt" ist ein leerer Cache. Sonst (kaputtes JSON, EACCES) würde das nächste Urteil die Datei mit
// genau einem Eintrag neu schreiben und alle bisherigen Urteile still vernichten.
async function readCache(path: string): Promise<Record<string, ReplyKind>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err; // Rechte o. Ä.: laut scheitern, nicht mit leerem Cache weiterarbeiten
  }
  try {
    return JSON.parse(text) as Record<string, ReplyKind>;
  } catch {
    // Kaputte Datei sichern statt überschreiben (Handarbeit lässt sich vielleicht retten), dann neu anfangen.
    await rename(path, `${path}.corrupt`);
    console.warn(`Cache ${path} war kaputt, gesichert als ${path}.corrupt; starte mit leerem Cache`);
    return {};
  }
}

// Erst in eine Nachbardatei, dann umbenennen: Ein Absturz mitten im Schreiben hinterlässt nie
// eine halbe JSON-Datei, die alle bisherigen Urteile unlesbar macht.
async function writeCache(path: string, cache: Record<string, ReplyKind>): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(cache, null, 2));
  await rename(tmp, path);
}

export function createCachedClassifier(opts: { ask: Ask; cachePath: string; ensureReady: () => Promise<void> }): Classifier {
  const { ask, cachePath, ensureReady } = opts;
  // Beide als Einmal-Promise (??=): gelesen bzw. gestartet wird erst, wenn es wirklich nötig
  // ist, und auch bei vielen parallelen Mails nur ein einziges Mal.
  let cache: Promise<Record<string, ReplyKind>> | null = null;
  let ready: Promise<boolean> | null = null;
  // Schreibzugriffe hintereinander: zwei parallele rename auf dieselbe temp-Datei kollidieren.
  let writing: Promise<void> = Promise.resolve();

  return async (mail, text) => {
    cache ??= readCache(cachePath);
    const known = (await cache)[mailKey(mail)];
    if (known) return known; // kostet keinen Modellaufruf und startet keinen Server

    // Wirft ensureReady, bleibt im ganzen Lauf jede NEUE Mail ohne Urteil. Der Abgleich
    // selbst scheitert nicht am Modell.
    ready ??= ensureReady().then(() => true, () => false);
    if (!(await ready)) return null;

    let kind: ReplyKind | undefined;
    try {
      const answer = await ask(`A=Absage B=Einladung C=Eingangsbestätigung D=sonstiges\nBetreff: ${mail.subject}\n${stripQuoted(text).slice(0, CONTEXT_CHARS)}`);
      kind = CODES[answer.trim().charAt(0).toUpperCase()];
    } catch {
      // Netzwerkfehler zählt wie eine unbrauchbare Antwort
    }
    // null nie cachen: Sonst wäre ein Ausfall des Modells für diese Mail für immer eingefroren.
    if (!kind) return null;
    const c = await cache;
    c[mailKey(mail)] = kind;
    writing = writing.then(() => writeCache(cachePath, c));
    await writing;
    return kind;
  };
}

// Für Tests des Aufrufers: ein Klassifizierer ohne Modell mit derselben Signatur. Wer den
// Klassifizierer als Parameter annimmt statt ihn fest zu verdrahten, startet in Tests nie
// versehentlich das echte Modell.
export const regexClassifier: Classifier = async (_mail, text) =>
  /leider|absage/i.test(text) ? 'rejection' : /einladen|termin/i.test(text) ? 'invitation' : 'other';

// ---- Demo -------------------------------------------------------------------------------

async function startMock() {
  const prompts: string[] = [];
  let broken = false;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const prompt: string = JSON.parse(raw).messages[0].content;
      prompts.push(prompt);
      res.setHeader('Content-Type', 'application/json');
      const letter = broken ? '???' : /leider/i.test(prompt) ? 'A' : 'B';
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: letter } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, prompts, setBroken: (b: boolean) => { broken = b; }, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

const createAsk = (host: string): Ask => async prompt => {
  const res = await fetch(`${host}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'classifier-preset', temperature: 0, max_tokens: 4, messages: [{ role: 'user', content: prompt }] }),
  });
  const data = await res.json() as { choices: { message: { content: string } }[] };
  return data.choices[0].message.content;
};

async function demo(): Promise<void> {
  assert.equal(stripQuoted('Danke, leider nein.\n\nAm 01.02.2026 um 10:00 schrieb Max:\n> ich bewerbe mich'), 'Danke, leider nein.');

  const dir = await mkdtemp(join(tmpdir(), 'verdict-cache-'));
  const cachePath = join(dir, 'reply-kinds.json');
  const mock = await startMock();
  const a: Mail = { date: new Date('2026-02-01T09:00:00Z'), from: 'hr@example.com', subject: 'Ihre Bewerbung' };
  const b: Mail = { date: new Date('2026-02-02T09:00:00Z'), from: 'jobs@example.com', subject: 'Termin' };
  const c: Mail = { date: new Date('2026-02-03T09:00:00Z'), from: 'info@example.com', subject: 'Re: Anfrage' };
  let starts = 0;
  const up = async () => { starts++; };
  try {
    // Lauf 1: zwei neue Mails parallel → zwei Modellaufrufe, ein Serverstart.
    let classify = createCachedClassifier({ ask: createAsk(mock.host), cachePath, ensureReady: up });
    assert.deepEqual(await Promise.all([classify(a, 'Leider haben wir uns anders entschieden.\n> ich bewerbe mich'), classify(b, 'Wir möchten Sie einladen.')]), ['rejection', 'invitation']);
    assert.equal(starts, 1);
    assert.ok(mock.prompts.every(p => !p.includes('ich bewerbe mich')), 'Zitat abgeschnitten');
    const stored = await readFile(cachePath, 'utf8');
    assert.ok(stored.includes(mailKey(a)) && !stored.includes('anders entschieden'), 'Schlüssel ja, Mailtext nein');

    // Lauf 2 (neuer Prozess): Bekanntes kommt aus der Datei, auch wenn der Server aus ist.
    classify = createCachedClassifier({ ask: createAsk(mock.host), cachePath, ensureReady: async () => { starts++; throw new Error('Server aus'); } });
    assert.equal(await classify(a, 'egal'), 'rejection');
    assert.equal(starts, 1, 'für Bekanntes wird der Server gar nicht erst gestartet');
    assert.equal(await classify(c, 'Neue Mail'), null, 'Server aus → offen');
    assert.equal(mock.prompts.length, 2);

    // Lauf 3: Modell antwortet Müll → null und nicht im Cache. Lauf 4 versucht es erneut.
    mock.setBroken(true);
    classify = createCachedClassifier({ ask: createAsk(mock.host), cachePath, ensureReady: up });
    assert.equal(await classify(c, 'Wir möchten Sie einladen.'), null);
    assert.ok(!(await readFile(cachePath, 'utf8')).includes(mailKey(c)), 'Fehlschlag nicht gecacht');
    mock.setBroken(false);
    classify = createCachedClassifier({ ask: createAsk(mock.host), cachePath, ensureReady: up });
    assert.equal(await classify(c, 'Wir möchten Sie einladen.'), 'invitation');
    assert.equal(Object.keys(JSON.parse(await readFile(cachePath, 'utf8'))).length, 3);

    assert.equal(await regexClassifier(a, 'Leider nein'), 'rejection');

    // Kaputte Cache-Datei: wird als .corrupt gesichert, die alten Urteile gehen nicht still verloren.
    await writeFile(cachePath, '{"halb":');
    classify = createCachedClassifier({ ask: createAsk(mock.host), cachePath, ensureReady: up });
    assert.equal(await classify(c, 'Wir möchten Sie einladen.'), 'invitation');
    assert.equal(await readFile(`${cachePath}.corrupt`, 'utf8'), '{"halb":');
    assert.equal(Object.keys(JSON.parse(await readFile(cachePath, 'utf8'))).length, 1);
    // Datei nicht lesbar (hier: ein Ordner statt Datei): kein stilles Überschreiben, der Fehler kommt an.
    const dirPath = join(dir, 'ist-ein-ordner.json');
    await mkdir(dirPath);
    await assert.rejects(createCachedClassifier({ ask: createAsk(mock.host), cachePath: dirPath, ensureReady: up })(a, 'x'), /EISDIR/);
    console.log('ok: Urteils-Cache geprüft');
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
}

demo().catch(err => { console.error(err); process.exit(1); });
