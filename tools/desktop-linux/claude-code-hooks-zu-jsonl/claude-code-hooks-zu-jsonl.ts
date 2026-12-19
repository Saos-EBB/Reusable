/*
Zustands-Daemon: JSONL-Dateien regelmäßig scannen und eine state.json atomar schreiben

Wozu:      Gegenstück zum Hook-Skript daneben. Ein Widget will nicht selbst hunderte Transcript-Dateien
           lesen. Ein kleiner Daemon tut das alle 2 s und schreibt EINE fertige state.json; das Widget
           liest nur diese Datei. Die Transcripts von Claude Code sind JSONL (eine JSON-Zeile pro Eintrag)
           und werden nur angehängt, deshalb lässt sich billig lesen.
Ablauf:    1. Alle <projekte>/<ordner>/<session>.jsonl auflisten, je Datei nur stat (mtime, size).
           2. Kopf einmal lesen: Arbeitsordner und erster echter Prompt (= Titel). Ändert sich nie mehr,
              also pro Datei merken.
           3. Veränderliches (hier: Ereigniszähler und letzte Farbe) nur aus dem NEU ANGEHÄNGTEN Teil lesen:
              gemerkte Position -> bis Dateiende, unvollständige letzte Zeile beim nächsten Mal nochmal.
           4. Zustand sortieren, in state.json.tmp schreiben, per rename austauschen.
           5. Alles in setInterval; ein Fehler in einem Durchlauf beendet den Daemon nicht.
Herkunft:  eigenes Projekt (privat): agent-tile/agentd/agentd.ts, agent-tile/docs/cc-format.md (Dateiformate)
Braucht:   Node >= 22.18 (führt .ts direkt aus), sonst nichts
Starten:   node claude-code-hooks-zu-jsonl.ts                     (Selbsttest in einem Temp-Ordner)
           PROJECTS_DIR=~/.claude/projects node claude-code-hooks-zu-jsonl.ts --daemon
           (schreibt nach $STATE_FILE, Vorgabe ~/.cache/agent-events/state.json)
Geprüft:   ja, am 2026-11-16 mit `node claude-code-hooks-zu-jsonl.ts` (nachgebaute Transcripts nach
           cc-format.md) und `tsc --noEmit --strict --target es2022 --module nodenext --types node`.
           Nicht gegen echte Claude-Code-Transcripts gelaufen; deren Felder können sich mit neuen
           Versionen ändern.

Fallstricke:
- Der Ordnername eines Projekts ist der Arbeitsordner mit "/" und "." zu "-" ersetzt. Das lässt sich
  nicht eindeutig zurückrechnen: den echten Pfad aus dem Feld `cwd` der Einträge lesen.
- Der erste `user`-Eintrag ist nicht immer der Prompt: Tool-Ergebnisse sind auch `user`-Einträge (dann
  ist `message.content` ein Array ohne Textblock), Unter-Agenten haben `isSidechain: true`.
- Beim Anhänge-Lesen kann die letzte Zeile halb geschrieben sein. Position nur bis zum letzten
  Zeilenende vorrücken. Ist die Datei KLEINER als gemerkt, wurde sie neu geschrieben: von vorn lesen.
- Jede Zeile einzeln in try/catch parsen: eine kaputte Zeile darf nicht die ganze Datei kosten.
- Vor JSON.parse billig vorfiltern (`line.includes(...)`), wenn nur wenige Zeilen interessieren.
- Dateien können zwischen readdir und stat verschwinden -> pro Datei abfangen.
- writeFileSync direkt auf state.json: ein Leser erwischt irgendwann eine halbe Datei. tmp + rename im
  selben Ordner ist atomar.
- Ein Fehler im setInterval-Callback ohne try/catch beendet den Prozess (im Original ungeschützt).
*/
import assert from 'node:assert/strict';
import {
  appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const INTERVAL_MS = 2000;
const ACTIVE_MS = 120_000; // "aktiv" = Datei in den letzten 2 Minuten geändert
const TITLE_LENGTH = 60;

interface Session {
  id: string;
  project: string; // echter Arbeitsordner aus dem Transcript
  title: string;
  mtime: number;
  active: boolean;
  entries: number; // Zahl der vollständigen Zeilen
  color: string | null;
}

// ── Kopf: einmal lesen, dann merken ──────────────────────────────────────────────────────────────────
interface Head { mtime: number; project: string; title: string }
const headCache = new Map<string, Head>();

function readHead(file: string, mtime: number): Head {
  const cached = headCache.get(file);
  // Mit Titel: fertig für immer. Ohne Titel: erst wieder lesen, wenn sich die Datei geändert hat.
  if (cached && (cached.title || cached.mtime === mtime)) return cached;

  let project = '';
  let title = '';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let entry: Record<string, any>;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!project && typeof entry.cwd === 'string') project = entry.cwd;
    if (!title && entry.type === 'user' && !entry.isSidechain) title = promptText(entry.message?.content);
    if (project && title) break; // der Rest der (evtl. riesigen) Datei interessiert hier nicht
  }
  const head = { mtime, project, title };
  headCache.set(file, head);
  return head;
}

/** Text des Prompts oder '' wenn der Eintrag kein Prompt ist (Tool-Ergebnis, Slash-Kommando). */
function promptText(content: unknown): string {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) text = content.find((block) => block?.type === 'text')?.text ?? '';
  if (/<(command-name|local-command-)/.test(text)) return '';
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TITLE_LENGTH);
}

// ── Veränderliches: nur den angehängten Teil lesen ───────────────────────────────────────────────────
interface Tail { offset: number; entries: number; color: string | null }
const tailCache = new Map<string, Tail>();

function readTail(file: string, size: number): Tail {
  let tail = tailCache.get(file) ?? { offset: 0, entries: 0, color: null };
  if (size < tail.offset) tail = { offset: 0, entries: 0, color: null }; // Datei wurde neu geschrieben
  if (size === tail.offset) return tail;

  const buffer = Buffer.alloc(size - tail.offset);
  const fd = openSync(file, 'r');
  let read = 0;
  try {
    read = readSync(fd, buffer, 0, buffer.length, tail.offset);
  } finally {
    closeSync(fd);
  }
  // Nur bis zum letzten Zeilenende auswerten; der Rest ist eine halb geschriebene Zeile.
  const lastNewline = buffer.subarray(0, read).lastIndexOf(10);
  if (lastNewline === -1) return tail;

  let { entries, color } = tail;
  for (const line of buffer.subarray(0, lastNewline).toString('utf8').split('\n')) {
    if (!line) continue;
    entries++;
    if (!line.includes('"agent-color"')) continue; // billiger Vorfilter vor JSON.parse
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'agent-color') color = entry.agentColor && entry.agentColor !== 'default' ? entry.agentColor : null;
    } catch {
      // kaputte Zeile überspringen
    }
  }
  const next = { offset: tail.offset + lastNewline + 1, entries, color };
  tailCache.set(file, next);
  return next;
}

// ── Scannen und schreiben ────────────────────────────────────────────────────────────────────────────
function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return []; // Ordner fehlt (noch): leerer Zustand statt Absturz
  }
}

export function scan(projectsDir: string, now = Date.now()): Session[] {
  const sessions: Session[] = [];
  for (const projectDir of listDir(projectsDir)) {
    for (const name of listDir(join(projectsDir, projectDir))) {
      if (!name.endsWith('.jsonl')) continue;
      const file = join(projectsDir, projectDir, name);
      try {
        const { mtimeMs: mtime, size } = statSync(file);
        const { project, title } = readHead(file, mtime);
        if (!title) continue; // Sitzung ohne Prompt, z. B. sofort wieder geschlossen
        const { entries, color } = readTail(file, size);
        sessions.push({ id: basename(name, '.jsonl'), project, title, mtime, active: now - mtime < ACTIVE_MS, entries, color });
      } catch {
        // Datei zwischen Auflisten und Lesen verschwunden: beim nächsten Durchlauf ist sie einfach weg
      }
    }
  }
  return sessions.sort((a, b) => b.mtime - a.mtime);
}

export function writeState(projectsDir: string, stateFile: string): void {
  const state = { updated: Date.now(), sessions: scan(projectsDir) };
  const tmp = `${stateFile}.tmp`; // im SELBEN Ordner, sonst ist rename kein atomarer Tausch
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, stateFile);
}

// ── Demo / Selbsttest ────────────────────────────────────────────────────────────────────────────────
function selfTest(): void {
  const root = mkdtempSync(join(tmpdir(), 'agentd-'));
  try {
    const projects = join(root, 'projects');
    const stateFile = join(root, 'cache', 'state.json');
    mkdirSync(join(projects, '-work-app'), { recursive: true });
    mkdirSync(dirname(stateFile), { recursive: true });
    const line = (entry: object) => `${JSON.stringify(entry)}\n`;

    const file = join(projects, '-work-app', 'abc-123.jsonl');
    writeFileSync(file,
      line({ type: 'user', cwd: '/work/app', message: { content: [{ type: 'tool_result', content: 'x' }] } }) + // kein Prompt
      'das ist keine JSON-Zeile\n' +
      line({ type: 'user', cwd: '/work/app', message: { content: 'Bitte   den <b>Login</b> reparieren' } }) +
      line({ type: 'agent-color', agentColor: 'pink' }));
    writeFileSync(join(projects, '-work-app', 'empty.jsonl'), line({ type: 'mode', cwd: '/work/app' }));

    writeState(projects, stateFile);
    let state = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.equal(state.sessions.length, 1, 'Sitzung ohne Prompt wird ausgelassen');
    assert.deepEqual(
      { ...state.sessions[0], mtime: 0 },
      { id: 'abc-123', project: '/work/app', title: 'Bitte den Login reparieren', mtime: 0, active: true, entries: 4, color: 'pink' },
    );

    // Anhängen: eine ganze Zeile und eine halbe. Nur die ganze zählt, die halbe wird später nachgeholt.
    const half = line({ type: 'agent-color', agentColor: 'cyan' });
    appendFileSync(file, line({ type: 'assistant', message: {} }) + half.slice(0, 12));
    assert.equal(scan(projects)[0]?.entries, 5);
    assert.equal(scan(projects)[0]?.color, 'pink');
    appendFileSync(file, half.slice(12));
    assert.deepEqual([scan(projects)[0]?.entries, scan(projects)[0]?.color], [6, 'cyan']);

    // Datei neu geschrieben (kleiner als die gemerkte Position): Zähler beginnt von vorn.
    writeFileSync(file, line({ type: 'user', cwd: '/work/app', message: { content: 'neu' } }));
    assert.deepEqual([scan(projects)[0]?.entries, scan(projects)[0]?.color], [1, null]);
    assert.equal(scan(projects)[0]?.title, 'Bitte den Login reparieren', 'Kopf kommt aus dem Cache');

    // Alte Datei gilt als inaktiv; fehlender Ordner gibt einen leeren Zustand.
    assert.equal(scan(projects, Date.now() + ACTIVE_MS + 1)[0]?.active, false);
    assert.deepEqual(scan(join(root, 'gibt-es-nicht')), []);
    assert.deepEqual(readdirSync(dirname(stateFile)), ['state.json'], 'keine .tmp-Datei übrig');

    writeState(projects, stateFile);
    state = JSON.parse(readFileSync(stateFile, 'utf8'));
    console.log(JSON.stringify(state.sessions[0]));
    console.log('Demo ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv.includes('--daemon')) {
  const projectsDir = process.env.PROJECTS_DIR ?? join(homedir(), '.claude', 'projects');
  const stateFile = process.env.STATE_FILE ?? join(homedir(), '.cache', 'agent-events', 'state.json');
  mkdirSync(dirname(stateFile), { recursive: true });
  const tick = () => {
    try {
      writeState(projectsDir, stateFile);
    } catch (error) {
      // Durchlauf überspringen, Daemon läuft weiter. Die alte state.json bleibt gültig.
      console.error(`scan fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  tick();
  setInterval(tick, INTERVAL_MS);
} else {
  selfTest();
}
