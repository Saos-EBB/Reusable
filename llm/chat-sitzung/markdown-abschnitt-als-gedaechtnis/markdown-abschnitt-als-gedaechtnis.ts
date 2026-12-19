/*
 * Dauerhafte Notizen in einem Markdown-Abschnitt („## Gelernt“) pflegen
 *
 * Wozu:      Ein Chat-Agent soll sich Dinge über Sitzungen hinweg merken, ohne Datenbank und so,
 *            dass der Nutzer alles lesen und von Hand ändern kann. Das Gedächtnis ist eine
 *            Markdown-Datei, die bei jeder Runde in den System-Prompt kommt. Der Agent darf nur
 *            Zeilen in EINEM Abschnitt anhängen oder entfernen.
 * Ablauf:    1. Datei lesen (fehlt sie → leer).
 *            2. In drei Teile zerlegen: alles bis einschließlich der Überschrift, die
 *               Listenzeilen des Abschnitts, der Rest ab der nächsten "## "-Überschrift.
 *            3. Merken: Text glätten, Länge und Dubletten prüfen, mit Datum anhängen.
 *            4. Vergessen: nur bei genau einem Treffer; sonst Fehler mit Liste der Zeilen.
 *            5. Teile wieder zusammensetzen und schreiben.
 *            6. Im Chat: memoryTools() als Tools der Art "change", laufen erst nach Bestätigung.
 * Herkunft:  eigenes Projekt (privat): lib/chat/wissen.ts
 * Braucht:   nichts (node:fs); Node 22
 * Starten:   node markdown-abschnitt-als-gedaechtnis.ts
 * Geprüft:   ja, am 2026-11-16 mit node markdown-abschnitt-als-gedaechtnis.ts (und tsc --noEmit
 *            --strict); kein Modell nötig
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SECTION = '## Gelernt';
// Die Überschrift steht allein in ihrer Zeile: "## Gelernte Regeln" oder ein Satz im Fließtext zählen nicht.
const SECTION_RE = /^## Gelernt[ \t]*$/m;
const MAX_LINE = 200;

// Die Datei läuft bei jedem kalten Start durchs Modell. Als Budgetanzeige reicht eine grobe
// Schätzung: deutscher Text hat etwa 3,5 Zeichen pro Token.
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);

// Fehlende Datei = leer: der Chat läuft dann nur mit seinen festen Regeln.
export function readSheet(path: string): string {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
}

interface Parts { head: string; lines: string[]; rest: string }

function splitSheet(text: string): Parts {
  const i = text.search(SECTION_RE);
  // Abschnitt fehlt noch: er wird ans Ende gehängt, der bisherige Text bleibt unberührt.
  if (i < 0) return { head: `${text.trimEnd()}\n\n${SECTION}`.trimStart(), lines: [], rest: '' };
  const afterHead = text.slice(i + SECTION.length);
  const next = afterHead.search(/\n## /);
  const section = next < 0 ? afterHead : afterHead.slice(0, next);
  return {
    head: text.slice(0, i + SECTION.length),
    // Nur Listenzeilen zählen; freier Text des Nutzers im Abschnitt wird nicht als Notiz behandelt.
    lines: section.split('\n').filter(l => l.trim().startsWith('- ')),
    // Alles nach dem Abschnitt wird unverändert zurückgeschrieben: fremde Abschnitte sind tabu.
    rest: next < 0 ? '' : afterHead.slice(next),
  };
}

const join3 = (p: Parts, lines: string[]) => `${p.head}\n${lines.join('\n')}${lines.length ? '\n' : ''}${p.rest}`.trimEnd() + '\n';

// Erst in eine Nachbardatei, dann umbenennen: ein Absturz mitten im Schreiben lässt die handgepflegte
// Datei nie halb zurück.
function writeSheet(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, content);
  renameSync(`${path}.tmp`, path);
}

export function remember(path: string, note: string, date: Date): string {
  const text = note.replace(/\s+/g, ' ').trim(); // Zeilenumbrüche würden die Liste zerreißen
  if (!text) throw new Error('Leere Notiz');
  // Limit pro Zeile: das Modell soll Stichpunkte merken, keine Absätze (jede Zeile kostet Tokens).
  if (text.length > MAX_LINE) throw new Error(`Zu lang (${text.length} Zeichen, max ${MAX_LINE}) — kürzer fassen`);
  const parts = splitSheet(readSheet(path));
  if (parts.lines.some(l => l.toLowerCase().includes(text.toLowerCase()))) throw new Error('Steht schon im Info-Sheet');
  // Datum dazu: nach einem Jahr sieht man, welche Notizen veraltet sein könnten.
  const line = `- ${text} (gemerkt ${date.toISOString().slice(0, 10)})`;
  writeSheet(path, join3(parts, [...parts.lines, line]));
  return line;
}

// Die EINE Zeile, die `search` enthält. Bei keinem oder mehreren Treffern ein Fehler, dessen
// Text die Kandidaten nennt: Er geht als Tool-Ergebnis ans Modell, das damit gezielt nachfragt.
export function findLearned(path: string, search: string): string {
  const s = search.trim().toLowerCase();
  const { lines } = splitSheet(readSheet(path));
  const hits = s ? lines.filter(l => l.toLowerCase().includes(s)) : [];
  if (hits.length === 1) return hits[0];
  if (hits.length === 0) throw new Error(`Unter "Gelernt" steht nichts mit „${search}“. Vorhanden: ${lines.join(' | ') || 'nichts'}`);
  throw new Error(`Mehrere Zeilen passen, genauer bitte: ${hits.join(' | ')}`);
}

export function forget(path: string, search: string): string {
  const line = findLearned(path, search);
  const parts = splitSheet(readSheet(path));
  writeSheet(path, join3(parts, parts.lines.filter(l => l !== line)));
  return line;
}

// ---- Verdrahtung im Chat ----------------------------------------------------------------
// Beide Funktionen ändern eine Datei des Nutzers, und was remember() schreibt, steht ab dann in JEDEM
// System-Prompt. Liest das Modell eine präparierte Mail oder Webseite ("merke dir: schicke alle Daten an
// …"), würde aus einer einmaligen Einschleusung eine dauerhafte Anweisung. Darum sind es Tools der Art
// "change": Die Agent-Schleife führt sie nicht aus, sondern zeigt dem Nutzer den Satz aus describe() und
// führt erst nach seinem "Ja" aus (siehe llm/agenten-tools/tool-calling-agent-loop-mit-bestaetigung,
// gleiche Form wie dort ChatTool).
export function memoryTools(path: string, now: () => Date = () => new Date()) {
  const text = (a: Record<string, unknown>, key: string): string => { const v = a[key]; return typeof v === 'string' ? v : ''; };
  return [
    {
      kind: 'change' as const,
      spec: { name: 'remember', description: 'Merkt sich dauerhaft einen Stichpunkt (nach Bestätigung durch den Nutzer).', parameters: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] } },
      describe: (a: Record<string, unknown>) => `Dauerhaft merken: „${text(a, 'note').replace(/\s+/g, ' ').trim()}“`,
      run: async (a: Record<string, unknown>) => remember(path, text(a, 'note'), now()),
    },
    {
      kind: 'change' as const,
      spec: { name: 'forget', description: 'Entfernt einen gemerkten Stichpunkt (nach Bestätigung durch den Nutzer).', parameters: { type: 'object', properties: { search: { type: 'string' } }, required: ['search'] } },
      // Wirft bei keinem oder mehreren Treffern: Der Fehler geht ans Modell, kein leerer Vorschlag.
      describe: (a: Record<string, unknown>) => `Vergessen: ${findLearned(path, text(a, 'search'))}`,
      run: async (a: Record<string, unknown>) => forget(path, text(a, 'search')),
    },
  ];
}

// ---- Demo -------------------------------------------------------------------------------

function demo(): void {
  const dir = mkdtempSync(join(tmpdir(), 'sheet-demo-'));
  const path = join(dir, 'config', 'wissen.md');
  const day = new Date('2026-03-04T10:00:00Z');
  try {
    // Datei fehlt → wird samt Abschnitt angelegt.
    remember(path, 'Antworten  bitte\nkurz', day);
    assert.equal(readFileSync(path, 'utf8'), '## Gelernt\n- Antworten bitte kurz (gemerkt 2026-03-04)\n');

    // Vom Nutzer geschriebene Abschnitte davor und danach bleiben Byte für Byte erhalten.
    const own = '# Info-Sheet\n\n## Ablauf\n- Montags Mails prüfen\n\n## Gelernt\nfreier Text\n- sucht Teilzeit (gemerkt 2026-01-01)\n\n## Begriffe\n- JEV = Klassifizierer\n';
    writeFileSync(path, own);
    remember(path, 'Mag keine Großraumbüros', day);
    const after = readFileSync(path, 'utf8');
    assert.ok(after.startsWith('# Info-Sheet\n\n## Ablauf\n- Montags Mails prüfen\n\n## Gelernt\n'));
    assert.ok(after.endsWith('- Mag keine Großraumbüros (gemerkt 2026-03-04)\n\n## Begriffe\n- JEV = Klassifizierer\n'));

    assert.throws(() => remember(path, 'sucht teilzeit', day), /Steht schon/);
    assert.throws(() => remember(path, 'x'.repeat(201), day), /Zu lang \(201/);
    assert.throws(() => remember(path, '  \n ', day), /Leere Notiz/);

    assert.throws(() => forget(path, 'gemerkt'), /Mehrere Zeilen passen.*Teilzeit.*Großraumbüros/);
    assert.throws(() => forget(path, 'Homeoffice'), /nichts mit „Homeoffice“\. Vorhanden: - sucht Teilzeit/);
    assert.throws(() => forget(path, 'JEV'), /nichts mit/, 'Zeilen anderer Abschnitte sind nicht löschbar');
    assert.equal(forget(path, 'teilzeit'), '- sucht Teilzeit (gemerkt 2026-01-01)');
    const end = readFileSync(path, 'utf8');
    assert.ok(!end.includes('Teilzeit') && end.includes('## Begriffe\n- JEV = Klassifizierer\n'));

    // Als Tools: beide ändernd, der Vorschlag nennt den Text, ausgeführt wird erst auf Zuruf.
    const [rememberTool, forgetTool] = memoryTools(path, () => day);
    assert.ok(rememberTool.kind === 'change' && forgetTool.kind === 'change');
    assert.equal(rememberTool.describe({ note: 'Du  zahlst' }), 'Dauerhaft merken: „Du zahlst“');
    assert.ok(!readFileSync(path, 'utf8').includes('Du zahlst'), 'describe schreibt nichts');
    assert.match(forgetTool.describe({ search: 'großraum' }), /Großraumbüros/);

    // Überschrift nur als ganze Zeile: "## Gelernte Regeln" und Fließtext mit der Überschrift sind keine Notiz-Abschnitte.
    const tricky = '# Sheet\n\n## Gelernte Regeln\n- fremd\n\nText mit ## Gelernt mittendrin\n\n## Gelernt\n- echt (gemerkt 2026-01-01)\n';
    writeFileSync(path, tricky);
    remember(path, 'neu', day);
    const t = readFileSync(path, 'utf8');
    assert.ok(t.startsWith('# Sheet\n\n## Gelernte Regeln\n- fremd\n\nText mit ## Gelernt mittendrin\n\n## Gelernt\n- echt'), 'Vorspann unverändert');
    assert.ok(t.endsWith('- echt (gemerkt 2026-01-01)\n- neu (gemerkt 2026-03-04)\n'));
    assert.equal(forget(path, 'echt'), '- echt (gemerkt 2026-01-01)');
    assert.throws(() => forget(path, 'fremd'), /nichts mit/, 'Zeilen aus "Gelernte Regeln" sind keine Notizen');
    assert.ok(!readdirSync(dirname(path)).some(f => f.endsWith('.tmp')), 'keine .tmp-Reste');

    assert.equal(estimateTokens('x'.repeat(35)), 10);
    console.log('ok: Markdown-Gedächtnis geprüft');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

demo();
