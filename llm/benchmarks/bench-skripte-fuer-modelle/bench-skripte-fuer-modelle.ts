/*
 * Bench-Skript für Modelle: feste Stichprobe, echter Codepfad, Ergebnisse fortlaufend in Markdown
 *
 * Wozu:      "Ist das neue Modell/Preset besser?" lässt sich nur beantworten, wenn jeder Lauf
 *            dieselben Fälle durch denselben Code schickt wie der echte Betrieb und die Zahlen
 *            über Wochen in einer Datei nebeneinander stehen.
 * Ablauf:    1. Argumente als --name=wert aus argv lesen.
 *            2. Stichprobe: je Klasse die ersten N Fälle nach ID (ID = Hash → fest, aber gemischt).
 *            3. Referenz = gespeichertes Label, überschrieben durch labels.json.
 *            4. Je Modus alle Fälle durch decide() schicken (derselbe Pfad wie produktiv),
 *               nur lesend, Zeit messen. Danach das Modell entladen.
 *            5. Je Modus eine Zeile an results.md anhängen, dazu eine Detaildatei mit den
 *               Abweichungen und die Vorhersagen als JSON.
 *            6. --rescore=<lauf>.json wertet gespeicherte Vorhersagen gegen die aktuellen
 *               Labels neu aus, ohne Modell.
 * Herkunft:  eigenes Projekt (privat): scripts/one-off/filter-model-bench.ts
 * Braucht:   LLM-Backend für die Modell-Modi (hier OpenAI-kompatibel); Node 22
 * Starten:   node bench-skripte-fuer-modelle.ts                       (Selbsttest mit Mock-Server)
 *            im Projekt: node bench.ts --modes=keyword,llm:preset-a --per-class=25 --label=notiz
 * Geprüft:   ja, am 2026-11-16 mit node bench-skripte-fuer-modelle.ts (und tsc --noEmit --strict)
 *            gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions antwortet;
 *            kein echtes Sprachmodell, die Trefferquoten der Demo sagen also nichts aus
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---- der "echte" Codepfad (im Projekt importiert, hier verkleinert) ---------------------

const CLASSES = ['bug', 'question', 'other'] as const;
type Label = (typeof CLASSES)[number];
interface Item { id: string; text: string; label: Label }
type Strategy = (item: Item) => Promise<Label>;

const keywordStrategy: Strategy = async item =>
  /fehler|absturz|kaputt/i.test(item.text) ? 'bug' : item.text.includes('?') ? 'question' : 'other';

function llmStrategy(host: string, model: string): Strategy {
  return async item => {
    const res = await fetch(`${host}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0, max_tokens: 4, messages: [{ role: 'user', content: `A=bug B=question C=other\n${item.text}` }] }),
    });
    // Ohne diese Prüfung wäre ein HTTP-Fehler ein TypeError mitten im Lauf (data.choices ist undefined).
    if (!res.ok) throw new Error(`Modellserver antwortete HTTP ${res.status} (Modell ${model})`);
    const data = await res.json() as { choices: { message: { content: string } }[] };
    return ({ A: 'bug', B: 'question', C: 'other' } as Record<string, Label>)[data.choices[0].message.content.trim().charAt(0)] ?? 'other';
  };
}

// Das Bench ruft GENAU diese Funktion. Ein nachgebauter Pfad im Bench-Skript misst etwas
// anderes als den Betrieb (z. B. fehlen dann Vorfilter, die im echten Lauf Fälle abfangen).
async function decide(item: Item, strategy: Strategy): Promise<Label> {
  if (item.text.trim().length < 3) return 'other'; // Vorfilter ohne Modell
  return strategy(item);
}

// ---- Bench ------------------------------------------------------------------------------

// Erst-N nach ID je Klasse: Die ID ist ein Hash, die Reihenfolge also zufällig gemischt, aber
// in jedem Lauf gleich. Math.random() würde Läufe unvergleichbar machen.
export function sample(items: Item[], perClass: number): Item[] {
  return CLASSES.flatMap(label => {
    const ofClass = items.filter(i => i.label === label).sort((a, b) => a.id.localeCompare(b.id));
    return perClass > 0 ? ofClass.slice(0, perClass) : ofClass; // 0 = alle
  });
}

// Ein Label oder eine Liste erlaubter Labels ("beides wäre in Ordnung").
type Labels = Record<string, Label | Label[]>;

// Gespeicherte Labels stammen meist selbst aus einem früheren Filter und sind keine Wahrheit.
// Die von Hand gepflegte Datei gewinnt. Gezogen wird trotzdem nach dem gespeicherten Label,
// damit die Stichprobe gleich bleibt, wenn jemand Labels korrigiert.
function reference(item: Item, labels: Labels, predicted: Label): Label {
  const label = labels[item.id];
  if (!label) return item.label;
  const allowed = Array.isArray(label) ? label : [label];
  return allowed.includes(predicted) ? predicted : allowed[0];
}

interface Row { id: string; text: string; stored: Label; predicted: Label; ms: number }
type Runs = Record<string, Row[]>;

const pct = (n: number, d: number) => (d === 0 ? '–' : `${Math.round((100 * n) / d)}%`);

function summarize(mode: string, rows: Row[], labels: Labels) {
  const refs = rows.map(r => reference({ id: r.id, text: r.text, label: r.stored }, labels, r.predicted));
  const wrong = rows.map((r, i) => ({ ...r, ref: refs[i] })).filter(r => r.predicted !== r.ref);
  const recall = CLASSES.map(c => pct(rows.filter((r, i) => refs[i] === c && r.predicted === c).length, refs.filter(ref => ref === c).length));
  return { mode, n: rows.length, correct: rows.length - wrong.length, recall, wrong, msPerItem: rows.reduce((s, r) => s + r.ms, 0) / (rows.length || 1) };
}

export interface BenchDeps {
  dataDir: string; // ein JSON pro Fall
  benchDir: string; // results.md, labels.json, Laufdateien
  host: string;
  unload?: (model: string) => Promise<void>;
  now?: () => Date;
}

export async function runBench(argv: string[], deps: BenchDeps): Promise<{ runFile: string | null; lines: string[] }> {
  // Kein Argument-Parser nötig: --name=wert reicht für Einweg-Skripte.
  const arg = (name: string) => argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const now = deps.now ?? (() => new Date());
  const stamp = now().toISOString().slice(0, 19);
  await mkdir(deps.benchDir, { recursive: true });
  let labels: Labels = {};
  try { labels = JSON.parse(await readFile(join(deps.benchDir, 'labels.json'), 'utf8')) as Labels; } catch { /* keine Labels gepflegt */ }

  let runs: Runs = {};
  const rescore = arg('rescore');
  const label = arg('label') ?? '';
  const outBase = join(deps.benchDir, `${stamp.replace(/[:T]/g, '-')}${label ? `_${label}` : ''}${rescore ? '_rescore' : ''}`);
  if (rescore) {
    runs = JSON.parse(await readFile(rescore, 'utf8')) as Runs;
  } else {
    const items: Item[] = [];
    for (const name of (await readdir(deps.dataDir)).filter(n => n.endsWith('.json'))) {
      items.push(JSON.parse(await readFile(join(deps.dataDir, name), 'utf8')) as Item);
    }
    const chosen = sample(items, Number(arg('per-class') ?? 25));
    for (const mode of (arg('modes') ?? 'keyword').split(',')) {
      // "llm:<preset>" = dieselbe Strategie mit anderem Modell/Preset (z. B. CPU gegen GPU).
      const [base, preset = 'default-model'] = mode.split(':');
      if (base !== 'keyword' && base !== 'llm') throw new Error(`Unbekannter Modus: ${mode}`);
      const strategy = base === 'llm' ? llmStrategy(deps.host, preset) : keywordStrategy;
      const rows: Row[] = [];
      for (const item of chosen) {
        const start = performance.now();
        const predicted = await decide(item, strategy); // nur lesend: nichts wird gespeichert
        rows.push({ id: item.id, text: item.text, stored: item.label, predicted, ms: performance.now() - start });
      }
      // Vor dem nächsten Modus entladen, damit nie zwei große Modelle zugleich im RAM liegen
      // (und das zweite nicht langsamer wirkt, weil das erste noch Speicher belegt).
      if (base === 'llm') await deps.unload?.(preset);
      runs[mode] = rows;
      // Sofort sichern: scheitert ein späterer Modus (Server weg, HTTP-Fehler), bleiben die Messungen davor erhalten
      // und lassen sich mit --rescore=<datei> auswerten.
      await writeFile(`${outBase}.json`, JSON.stringify(runs));
    }
  }

  const nLabels = Object.keys(labels).length;
  const summaries = Object.entries(runs).map(([mode, rows]) => summarize(mode, rows, labels));

  // Detaildatei: jede Abweichung einzeln, zum Nachlesen, WARUM eine Zahl schlechter wurde.
  let detail = `# Bench ${stamp}${label ? ` — ${label}` : ''}\n`;
  for (const s of summaries) {
    detail += `\n## ${s.mode}\n\n${s.correct}/${s.n} richtig\n\n| Referenz | vorhergesagt | id | Text |\n|---|---|---|---|\n`;
    for (const w of s.wrong) detail += `| ${w.ref} | ${w.predicted} | ${w.id} | ${w.text.replace(/\|/g, '/').slice(0, 60)} |\n`;
  }
  await writeFile(`${outBase}.md`, detail);
  // Vorhersagen ohne Referenz speichern: die wird beim Neuauswerten frisch dazugerechnet.
  if (!rescore) await writeFile(`${outBase}.json`, JSON.stringify(runs));

  // results.md wächst über alle Läufe: appendFile statt neu schreiben, Kopf nur beim ersten Mal.
  const results = join(deps.benchDir, 'results.md');
  let existing = '';
  try { existing = await readFile(results, 'utf8'); } catch { /* erster Lauf */ }
  if (!existing) {
    await appendFile(results, `# Bench\n\n| Zeit | Label | Modus | n | richtig | Recall ${CLASSES.join('/')} | Ø ms/Fall |\n|---|---|---|---|---|---|---|\n`);
  }
  const lines = summaries.map(s =>
    `| ${stamp.replace('T', ' ')} | ${label}${nLabels ? ` (Labels ${nLabels})` : ''}${rescore ? ' (neu ausgewertet)' : ''} | ${s.mode} | ${s.n} | ${pct(s.correct, s.n)} | ${s.recall.join(' / ')} | ${s.msPerItem.toFixed(0)} |`);
  for (const line of lines) await appendFile(results, `${line}\n`);
  return { runFile: rescore ? null : `${outBase}.json`, lines };
}

// ---- Demo -------------------------------------------------------------------------------

async function startMock() {
  let chats = 0;
  const unloaded: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/models/unload') { unloaded.push(body.model); res.end('{}'); return; }
      if (body.model === 'preset-bad') { res.statusCode = 500; res.end('{}'); return; } // Fehlerfall für die Demo
      chats++;
      // Das "Modell" hält jede Frage für eine Frage und alles andere für "other".
      const letter = String(body.messages[0].content).includes('?') ? 'B' : 'C';
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: letter } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, chats: () => chats, unloaded, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function demo(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'bench-demo-'));
  const dataDir = join(root, 'items');
  const benchDir = join(root, 'bench');
  await mkdir(dataDir);
  const texts: [string, Label][] = [
    ['Absturz beim Speichern', 'bug'], ['Fehler 500 im Export', 'bug'], ['Knopf reagiert nicht', 'bug'],
    ['Wie exportiere ich?', 'question'], ['Gibt es einen Dunkelmodus?', 'question'], ['Wo ist das Menü?', 'question'],
    ['Danke fürs Update', 'other'], ['Tolles Werkzeug', 'other'], ['Ist das ein Fehler?', 'other'],
  ];
  const items = texts.map(([text, label]) => ({ id: createHash('sha256').update(text).digest('hex').slice(0, 16), text, label }));
  for (const item of items) await writeFile(join(dataDir, `${item.id}.json`), JSON.stringify(item));

  const mock = await startMock();
  try {
    assert.deepEqual(sample(items, 2).map(i => i.id), sample([...items].reverse(), 2).map(i => i.id), 'Stichprobe hängt nicht von der Lesereihenfolge ab');
    const deps: BenchDeps = {
      dataDir, benchDir, host: mock.host, now: () => new Date('2026-01-02T03:04:05Z'),
      unload: async model => { await fetch(`${mock.host}/models/unload`, { method: 'POST', body: JSON.stringify({ model }) }); },
    };
    const first = await runBench(['--modes=keyword,llm:preset-a', '--per-class=2', '--label=demo'], deps);
    assert.equal(first.lines.length, 2);
    assert.match(first.lines[0], /\| keyword \| 6 \|/);
    assert.equal(mock.chats(), 6, 'ein Modellaufruf pro Fall');
    assert.deepEqual(mock.unloaded, ['preset-a']);

    // Ein Label korrigieren und ohne Modell neu auswerten.
    const sampled = sample(items, 2);
    const before = sampled.filter(i => i.label === 'bug').length;
    assert.equal(before, 2);
    await writeFile(join(benchDir, 'labels.json'), JSON.stringify({ [sampled[0].id]: ['bug', 'other'] }));
    const second = await runBench([`--rescore=${first.runFile}`, '--label=demo'], { ...deps, now: () => new Date('2026-01-02T04:00:00Z') });
    assert.equal(mock.chats(), 6, 'Neuauswertung braucht kein Modell');
    assert.match(second.lines[1], /Labels 1\).*neu ausgewertet.*llm:preset-a/);
    // Das Mock-"Modell" sagte bei beiden Bugs "other"; einer davon ist jetzt erlaubt (3 → 4 von 6).
    assert.match(first.lines[1], /\| 50% \|/);
    assert.match(second.lines[1], /\| 67% \|/);

    const results = await readFile(join(benchDir, 'results.md'), 'utf8');
    assert.equal(results.split('\n').filter(l => l.startsWith('| 2026')).length, 4, 'Zeilen sammeln sich über Läufe');
    assert.equal(results.match(/# Bench/g)?.length, 1, 'Kopf nur einmal');

    // HTTP-Fehler im zweiten Modus: klare Meldung, und die Messung des ersten Modus ist schon gespeichert.
    await assert.rejects(
      runBench(['--modes=keyword,llm:preset-bad', '--per-class=2', '--label=fail'], { ...deps, now: () => new Date('2026-01-02T05:00:00Z') }),
      /HTTP 500 \(Modell preset-bad\)/,
    );
    const saved = JSON.parse(await readFile(join(benchDir, '2026-01-02-05-00-00_fail.json'), 'utf8')) as Runs;
    assert.deepEqual(Object.keys(saved), ['keyword']);
    assert.equal(saved.keyword.length, 6);
    console.log('ok: Bench-Skript geprüft');
  } finally {
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
}

demo().catch(err => { console.error(err); process.exit(1); });
