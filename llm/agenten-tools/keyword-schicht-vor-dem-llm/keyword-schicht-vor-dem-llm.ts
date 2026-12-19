/*
 * Schicht 1 vor dem Modell: kurze Befehle per Stichwort direkt zur Bestätigungskarte
 *
 * Wozu:      Ein lokales Modell braucht für "sync mal die Mails" viele Sekunden. Klare, kurze
 *            Befehle werden deshalb per Regex auf Tool + Argumente abgebildet und ohne
 *            Modellaufruf als Vorschlag angezeigt. Alles andere geht an das LLM.
 * Ablauf:    1. Eingabe trimmen, klein schreiben.
 *            2. Ausschlüsse: leer, zu lang, enthält "?", enthält eine Verneinung → kein Treffer.
 *            3. Stichwort-Regexe der Reihe nach prüfen → { tool, args }.
 *            4. Treffer nur verwenden, wenn das Tool existiert UND kein Lese-Tool ist;
 *               dann Vorschlag (Bestätigungskarte) bauen, sonst ans Modell weiterreichen.
 * Herkunft:  eigenes Projekt (privat): lib/chat/keywords.ts, Einbindung lib/chat/session.ts (send)
 * Braucht:   nichts (Node 22 führt die .ts-Datei direkt aus)
 * Starten:   node keyword-schicht-vor-dem-llm.ts
 * Geprüft:   ja, am 2026-11-16 mit node keyword-schicht-vor-dem-llm.ts (und tsc --noEmit --strict);
 *            kein Modell nötig, der Modell-Weg ist in der Demo eine Zählfunktion
 */
import assert from 'node:assert/strict';

export interface KeywordHit {
  tool: string;
  args: Record<string, unknown>;
}

// Lange Sätze sind selten reine Befehle ("kannst du mir erklären, warum der Filter ...").
const MAX_CHARS = 60;
// "nicht scrapen" enthält das Stichwort, meint aber das Gegenteil.
const NEGATION = /\b(nicht|kein|keine|keinen|nein|stop|stopp)\b/;

export function matchKeyword(input: string): KeywordHit | null {
  const text = input.trim().toLowerCase();
  // Eine Frage ("läuft der sync?") will eine Antwort, keine Aktion.
  if (!text || text.length > MAX_CHARS || text.includes('?') || NEGATION.test(text)) return null;

  if (/\b(scrape|scrapen)\b/.test(text)) return { tool: 'start_scrape', args: {} };
  if (/\bfilter/.test(text)) {
    // Argumente kommen aus weiteren Stichwörtern im selben Satz.
    return { tool: 'start_filter', args: { scope: /\b(alle|all)\b/.test(text) ? 'all' : 'new' } };
  }
  if (/\b(sync|synchronisier\w*)\b/.test(text)) return { tool: 'mail_sync', args: {} };
  return null;
}

// ---- Einbindung -------------------------------------------------------------------------

type ToolKind = 'read' | 'change';
interface Tool {
  name: string;
  kind: ToolKind;
  describe(args: Record<string, unknown>): string;
}
interface Proposal {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}
type Answer = { via: 'keyword'; proposal: Proposal } | { via: 'model'; reply: string };

// Das Muster ist NUR sicher, weil jeder Treffer eine Bestätigung braucht: Ein falscher Treffer
// kostet ein "Nein". Darum auch die Sperre für Lese-Tools: die laufen sonst ohne Rückfrage,
// ein Fehltreffer würde dort einfach eine falsche Antwort liefern.
export async function handleInput(text: string, tools: Tool[], askModel: (text: string) => Promise<string>): Promise<Answer> {
  const hit = matchKeyword(text);
  const tool = hit && tools.find(t => t.name === hit.tool && t.kind !== 'read');
  if (hit && tool) {
    return { via: 'keyword', proposal: { tool: hit.tool, args: hit.args, summary: tool.describe(hit.args) } };
  }
  return { via: 'model', reply: await askModel(text) };
}

// ---- Demo -------------------------------------------------------------------------------

async function demo(): Promise<void> {
  assert.deepEqual(matchKeyword('Filter bitte alle'), { tool: 'start_filter', args: { scope: 'all' } });
  assert.deepEqual(matchKeyword('sync mal die mails'), { tool: 'mail_sync', args: {} });
  assert.equal(matchKeyword('läuft der sync noch?'), null, 'Frage');
  assert.equal(matchKeyword('bitte nicht scrapen'), null, 'Verneinung');
  assert.equal(matchKeyword('scrapen '.repeat(10)), null, 'zu lang');
  assert.equal(matchKeyword('wie ist das wetter'), null, 'kein Stichwort');

  const tools: Tool[] = [
    { name: 'start_filter', kind: 'change', describe: a => `Filterlauf starten (${String(a.scope)})` },
    // Angenommen, der Sync wäre nur lesend: dann darf die Stichwort-Schicht ihn nicht abkürzen.
    { name: 'mail_sync', kind: 'read', describe: () => 'Mails abgleichen' },
  ];
  let modelCalls = 0;
  const askModel = async (t: string) => { modelCalls++; return `Modell-Antwort auf: ${t}`; };

  const a = await handleInput('filter alle', tools, askModel);
  assert.equal(a.via, 'keyword');
  assert.equal(a.via === 'keyword' && a.proposal.summary, 'Filterlauf starten (all)');
  assert.equal(modelCalls, 0, 'Treffer kostet keinen Modellaufruf');

  assert.equal((await handleInput('sync', tools, askModel)).via, 'model', 'Lese-Tool geht ans Modell');
  assert.equal((await handleInput('scrape', tools, askModel)).via, 'model', 'unbekanntes Tool geht ans Modell');
  assert.equal((await handleInput('Warum filtert er so viel?', tools, askModel)).via, 'model');
  assert.equal(modelCalls, 3);
  console.log('ok: Stichwort-Schicht geprüft');
}

demo().catch(err => { console.error(err); process.exit(1); });
