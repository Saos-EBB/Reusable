/*
 * Vor dem Wecken eines Modells RAM-Bedarf und freien Speicher anzeigen
 *
 * Wozu:      Ein lokales Modell belegt beim Laden viele GB. Bevor ein Klick in der Oberfläche
 *            ein schlafendes Modell weckt oder den Server startet, sieht der Nutzer, wie viel
 *            das Modell braucht und wie viel gerade frei ist, und kann ablehnen. Ist alles
 *            Nötige schon geladen, wird nicht gefragt.
 * Ablauf:    1. Server: je Rolle (writer/classifier) den Ladezustand vom LLM-Server holen.
 *            2. Modellgröße = Dateigröße des GGUF, Pfad aus der Preset-INI des Servers.
 *            3. Freier Speicher = MemAvailable aus /proc/meminfo.
 *            4. Route GET /api/llm/ram?roles=writer,classifier liefert das als JSON.
 *            5. Oberfläche: Text aus der Antwort bauen (reine Funktion); null → nicht fragen,
 *               sonst confirm().
 * Herkunft:  eigenes Projekt (privat): lib/llm/ram.ts, scripts/routes/llm.ts, ui/hooks/ram-frage.ts,
 *            lib/llm/llamacpp.ts (llamaModelStatus)
 * Braucht:   Linux (/proc/meminfo); im Betrieb llama-server im Router-Modus (GET /models); Node 22
 * Starten:   node ram-rueckfrage-vor-modellstart.ts
 * Geprüft:   ja, am 2026-11-16 mit node ram-rueckfrage-vor-modellstart.ts (und tsc --noEmit
 *            --strict) unter Linux gegen einen In-Process-HTTP-Server, der GET /models eines
 *            llama-server im Router-Modus nachbildet; confirm ist in der Demo eine Funktion,
 *            kein Browser
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---- Serverseite ------------------------------------------------------------------------

export type Role = 'writer' | 'classifier';
type Status = 'loaded' | 'loading' | 'unloaded' | 'down'; // down = Server nicht erreichbar

export interface RamStatus {
  role: Role;
  model: string;
  status: Status;
  other: string | null; // ein anderes Modell, das gerade im RAM liegt und weichen müsste
  modelGb: number | null;
  availableGb: number | null;
}

const gb = (bytes: number) => Math.round(bytes / 1e8) / 10; // eine Nachkommastelle

// Pfad des GGUF für ein Preset aus der INI: Abschnitt suchen, darin die Zeile "model = ...".
// "]" gehört zum Vergleich, sonst trifft "writer" auch den Abschnitt "writer-cpu".
export function modelFile(ini: string, preset: string, modelsDir: string): string | null {
  const section = ini.split(/^\[/m).find(s => s.startsWith(`${preset}]`));
  const line = section?.match(/^model\s*=\s*(.+)$/m)?.[1].trim();
  return line ? line.replace('{{MODELS_DIR}}', modelsDir) : null;
}

// Text injizierbar, damit die Funktion ohne /proc testbar ist. MemAvailable, nicht MemFree:
// MemFree zählt den Seitencache als belegt und wirkt deshalb immer zu knapp.
export function availableGb(meminfo?: string): number | null {
  try {
    const kb = (meminfo ?? readFileSync('/proc/meminfo', 'utf8')).match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1];
    return kb ? gb(Number(kb) * 1024) : null;
  } catch {
    return null; // kein Linux: die Rückfrage kommt dann ohne diese Zeile
  }
}

async function modelStatus(llmHost: string, model: string): Promise<{ status: Status; other: string | null }> {
  try {
    const res = await fetch(`${llmHost}/models`, { signal: AbortSignal.timeout(2000) });
    const data = await res.json() as { data?: { id: string; status?: { value?: string } }[] };
    const active = (v?: string) => v === 'loaded' || v === 'loading';
    const own = data.data?.find(m => m.id === model)?.status?.value;
    const other = (data.data ?? []).find(m => m.id !== model && active(m.status?.value));
    return { status: own === 'loaded' || own === 'loading' ? own : 'unloaded', other: other?.id ?? null };
  } catch {
    return { status: 'down', other: null };
  }
}

export interface RamConfig { llmHost: string; iniPath: string; modelsDir: string; models: Record<Role, string> }

export async function ramStatus(role: Role, cfg: RamConfig): Promise<RamStatus> {
  const model = cfg.models[role];
  const s = await modelStatus(cfg.llmHost, model);
  let modelGb: number | null = null;
  try {
    // Dateigröße ≈ RAM für die Gewichte. Der Kontext kommt noch dazu (je nach Größe einige GB);
    // das sagt der Text der Rückfrage dazu, statt eine genaue Zahl vorzutäuschen.
    const file = modelFile(readFileSync(cfg.iniPath, 'utf8'), model, cfg.modelsDir);
    modelGb = file ? gb(statSync(file).size) : null;
  } catch { /* Datei fehlt: Größe unbekannt */ }
  return { role, model, status: s.status, other: s.other, modelGb, availableGb: availableGb() };
}

// Route-Kern: unbekannte Rollen aus der Query fallen still weg.
export async function handleRamRoute(url: URL, cfg: RamConfig): Promise<RamStatus[] | null> {
  if (url.pathname !== '/api/llm/ram') return null;
  const roles = (url.searchParams.get('roles') ?? 'writer').split(',').filter((r): r is Role => r === 'writer' || r === 'classifier');
  return Promise.all(roles.map(r => ramStatus(r, cfg)));
}

// ---- Oberfläche -------------------------------------------------------------------------

const NAME: Record<Role, string> = { writer: 'Textmodell', classifier: 'Klassifizierer' };

// Reine Funktion, getrennt vom confirm(): So ist der Text unter Node testbar, ohne window.
// null = nichts zu fragen.
export function ramQuestionText(purpose: string, status: RamStatus[]): string | null {
  const toWake = status.filter(s => s.status === 'unloaded' || s.status === 'down');
  if (toWake.length === 0) return null; // "loading" zählt als wach: die Entscheidung fiel schon
  return [
    `${purpose} weckt ein Modell auf.`,
    status.some(s => s.status === 'down') ? 'Der LLM-Server ist aus und wird gestartet.' : null,
    '',
    ...toWake.map(s => `• ${NAME[s.role]}: ~${s.modelGb ?? '?'} GB (+ Kontext)`),
    toWake.length > 1 ? '(nacheinander, nie beide zugleich im RAM)' : null,
    status[0]?.availableGb != null ? `Gerade verfügbar: ${status[0].availableGb} GB` : null,
    '',
    'Trotzdem starten?',
  ].filter((line): line is string => line !== null).join('\n');
}

// true = weitermachen. Im Browser: confirm = window.confirm, baseUrl = ''.
export async function ramQuestion(roles: Role[], purpose: string, confirm: (text: string) => boolean, baseUrl = ''): Promise<boolean> {
  let status: RamStatus[];
  try {
    status = await (await fetch(`${baseUrl}/api/llm/ram?roles=${roles.join(',')}`)).json() as RamStatus[];
  } catch {
    // Stand nicht abrufbar: trotzdem fragen, nicht still starten.
    return confirm(`${purpose} braucht ein Modell — RAM-Stand nicht abrufbar. Trotzdem starten?`);
  }
  const text = ramQuestionText(purpose, status);
  return text === null || confirm(text);
}

// ---- Demo -------------------------------------------------------------------------------

async function listen(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

async function demo(): Promise<void> {
  const ini = '[*]\nc = 4096\n\n[writer]\nmodel = {{MODELS_DIR}}/w.gguf\n\n[writer-cpu]\nmodel = {{MODELS_DIR}}/w-cpu.gguf\nngl = 0\n\n[classifier]\nmodel = {{MODELS_DIR}}/c.gguf\n';
  assert.equal(modelFile(ini, 'writer', '/m'), '/m/w.gguf', 'nicht der Abschnitt writer-cpu');
  assert.equal(modelFile(ini, 'unknown', '/m'), null);
  assert.equal(availableGb('MemTotal:       32000000 kB\nMemFree:         1000000 kB\nMemAvailable:   12500000 kB\n'), 12.8);
  assert.equal(availableGb('kaputt'), null);
  assert.equal(typeof availableGb(), 'number', 'echtes /proc/meminfo lesbar');

  const dir = mkdtempSync(join(tmpdir(), 'ram-demo-'));
  writeFileSync(join(dir, 'models.ini'), ini);
  writeFileSync(join(dir, 'w.gguf'), '');
  truncateSync(join(dir, 'w.gguf'), 250_000_000); // 0,3 GB als Platzhalter; Sparse-Datei, belegt keinen Plattenplatz
  let states: Record<string, string> = { writer: 'unloaded', classifier: 'loaded' };
  const llm = await listen((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: Object.entries(states).map(([id, value]) => ({ id, status: { value } })) }));
  });
  const cfg: RamConfig = { llmHost: llm.host, iniPath: join(dir, 'models.ini'), modelsDir: dir, models: { writer: 'writer', classifier: 'classifier' } };
  const app = await listen(async (req, res) => {
    const body = await handleRamRoute(new URL(req.url ?? '/', 'http://x'), cfg);
    res.statusCode = body ? 200 : 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  });
  const asked: string[] = [];
  const confirm = (answer: boolean) => (text: string) => { asked.push(text); return answer; };
  try {
    // Schlafendes Modell → Frage mit Größe, fremdem Modell im Status, Ablehnung möglich.
    assert.equal(await ramQuestion(['writer'], 'Der Brief', confirm(false), app.host), false);
    assert.match(asked[0], /^Der Brief weckt ein Modell auf\.\n\n• Textmodell: ~0\.3 GB \(\+ Kontext\)\nGerade verfügbar: [\d.]+ GB\n\nTrotzdem starten\?$/);
    const [writer] = await handleRamRoute(new URL(`${app.host}/api/llm/ram?roles=writer,unsinn`), cfg) as RamStatus[];
    assert.equal(writer.other, 'classifier');

    // Alles geladen → keine Frage.
    states = { writer: 'loaded', classifier: 'loading' };
    assert.equal(await ramQuestion(['writer', 'classifier'], 'Der Lauf', confirm(false), app.host), true);
    assert.equal(asked.length, 1);

    // LLM-Server aus → beide Rollen, Hinweis auf den Start; Größe des Klassifizierers unbekannt.
    await llm.close();
    assert.equal(await ramQuestion(['writer', 'classifier'], 'Der Lauf', confirm(true), app.host), true);
    assert.match(asked[1], /wird gestartet[\s\S]*Klassifizierer: ~\? GB[\s\S]*nacheinander/);

    // Eigene Route nicht erreichbar → trotzdem fragen.
    await app.close();
    assert.equal(await ramQuestion(['writer'], 'Der Brief', confirm(false), app.host), false);
    assert.match(asked[2], /RAM-Stand nicht abrufbar/);
    console.log('ok: RAM-Rückfrage geprüft');
  } finally {
    await llm.close().catch(() => {});
    await app.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

demo().catch(err => { console.error(err); process.exit(1); });
