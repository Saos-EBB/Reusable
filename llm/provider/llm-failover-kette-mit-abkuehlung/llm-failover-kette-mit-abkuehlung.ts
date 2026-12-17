/*
 * LLM-Failover-Kette: Anbieter der Reihe nach, Abkühl-Leiter pro Anbieter, Wechsel nur vor dem
 * ersten Stream-Ereignis
 *
 * Wozu:      Mehrere LLM-Anbieter stehen bereit (z. B. ein gehosteter, ein zweiter gehosteter,
 *            ein lokaler). Fällt der erste aus (Guthaben leer, Schlüssel ungültig, überlastet),
 *            soll der Aufruf beim nächsten landen, ohne dass der Aufrufer es merkt. Ein Anbieter,
 *            der gerade kaputt ist, wird eine Weile übersprungen statt bei jedem Aufruf erneut
 *            seinen Fehler oder Timeout abzuwarten.
 * Ablauf:    1. Die Kette ist eine geordnete Liste von Anbietern (vorne = bevorzugt).
 *            2. Vor jedem Versuch fragt sie die Gesundheitstabelle: Anbieter gesperrt → überspringen.
 *            3. Fehler einordnen:
 *               - endgültig (401, 402, 403): dieser Anbieter wird nicht von selbst gesund → sofort
 *                 sperren und weiter zum nächsten;
 *               - vorübergehend (408, 429, 5xx, Netzfehler ohne Status): Zähler erhöhen, erst ab
 *                 N Fehlern in Folge sperren; weiter zum nächsten;
 *               - Anfragefehler (z. B. 400, 404, 422): liegt an der Anfrage, ein anderer Anbieter
 *                 hilft nicht → durchreichen, Anbieter bleibt gesund;
 *               - Abbruch durch den Aufrufer (AbortSignal): durchreichen, nichts zählen.
 *            4. Sperrdauer aus einer Leiter (Standard 1, 5, 30 min): jede neue Sperre ohne
 *               Erfolg dazwischen nimmt die nächste Stufe, die letzte bleibt stehen.
 *            5. Nach Ablauf der Sperre bekommt der Anbieter EINEN Probeversuch: Die Tabelle merkt
 *               sich, dass er läuft; parallele Aufrufe überspringen den Anbieter so lange (wie
 *               gesperrt). Erfolg setzt alles zurück, ein Fehler sperrt sofort mit der nächsten
 *               Stufe. Endet der Probeversuch ohne Urteil (Anfragefehler, Abbruch, Aufrufer hört
 *               mitten im Stream auf), wird er freigegeben und der nächste Aufruf probiert.
 *            6. Streams: Gewechselt wird nur, solange noch kein Teil beim Aufrufer angekommen ist.
 *               Ist das erste Ereignis raus, wird ein späterer Fehler gezählt und durchgereicht;
 *               ein zweiter Anbieter würde sonst den Anfang doppelt oder anders liefern.
 *            7. Die Tabelle lebt im Prozess, nicht in der Kette: wird die Kette neu gebaut
 *               (Konfig neu geladen, Reihenfolge geändert), bleiben Sperren und Zähler erhalten.
 * Grenzen:   Sind alle Anbieter gesperrt, wirft die Kette KetteLeer (mit der frühesten Freigabe);
 *            sie probiert dann keinen gesperrten "trotzdem". Der Zustand ist nur im Speicher: ein
 *            Neustart des Prozesses vergisst die Sperren. Mehrere Prozesse teilen nichts.
 *            Keine Kostenlogik, keine Lastverteilung (immer der vorderste gesunde Anbieter).
 *            Der Probeversuch ist nur so begrenzt wie der Adapter: hängt dessen Aufruf ohne
 *            Timeout ewig, bleibt der Anbieter so lange übersprungen. Adapter brauchen also einen
 *            eigenen Timeout (oder ein AbortSignal mit Frist).
 * Werte:     Schwelle N und die Leiter sind Beispielwerte (N = 3; 1/5/30 min), im Projekt
 *            festlegen.
 * Herkunft:  Idee aus ARTEX (BaaRai, AGPL-3.0; llmpool/pool.go, llmpool/health.go), nur Idee,
 *            eigene Umsetzung in eigenen Worten, kein Code übernommen. Anbieter-Form angelehnt an
 *            llm/provider/llm-provider-interface-registry (Saos' Code). Verwandt:
 *            llm/provider/llm-registry-als-config (woher die Liste der Anbieter kommt),
 *            backend/lastschutz-robustheit/fehlerbremse-circuit-breaker (einfache Bremse ohne
 *            Abkühlzeit und ohne Wechsel).
 * Braucht:   nichts; Node 22.18+ (führt .ts direkt aus), node:test
 * Starten:   node --test --test-reporter spec llm-failover-kette-mit-abkuehlung.ts
 * Geprüft:   ja, am 2026-12-17 mit dem Befehl oben (Node 26.15.0) und tsc --noEmit --strict
 *            (TypeScript 7.0.2); drei Fake-Anbieter (402, 429, Abbruch mitten im Stream) und
 *            eine Fake-Uhr, kein echter Anbieter: 12/12 grün; drei Gegenproben (Wechsel nach dem
 *            ersten Token erlaubt, Probeversuch ohne Sofortsperre, Probeversuch ohne Begrenzung
 *            bei parallelen Aufrufen) lassen je einen Test scheitern
 * Fallstrick: Liegt weiter oben eine package.json mit "type": "commonjs", lädt Node die Datei
 *            als CommonJS und scheitert am import. Dann in einem Ordner ohne solche package.json
 *            starten.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// ---- Anbieter-Form ----------------------------------------------------------------------

// Schmaler Ausschnitt aus dem LlmProvider-Interface (llm-provider-interface-registry): Die Kette
// braucht nur Name, chat und optional stream. Ein vorhandener Provider passt, wenn er stream
// nachrüstet; ohne stream wird er beim Streamen übersprungen.
export interface ChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  signal?: AbortSignal;
}

export interface Anbieter {
  name: string;
  chat(req: ChatRequest): Promise<string>;
  stream?(req: ChatRequest): AsyncIterable<string>;
}

// Adapter sollen bei nicht-2xx diesen Fehler werfen, damit die Kette den Status kennt.
// Ohne status gilt ein Fehler als Netzfehler (vorübergehend).
export class AnbieterFehler extends Error {
  status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AnbieterFehler';
    this.status = status;
  }
}

export class KetteLeer extends Error {
  freiAb: number | undefined; // früheste Freigabe (ms), falls alle nur gesperrt sind
  gruende: string[];
  constructor(gruende: string[], freiAb?: number) {
    super(`Kein Anbieter verfügbar: ${gruende.join('; ')}`);
    this.name = 'KetteLeer';
    this.gruende = gruende;
    this.freiAb = freiAb;
  }
}

type Einordnung = 'endgueltig' | 'voruebergehend' | 'anfrage' | 'abbruch';

function einordnen(err: unknown, signal?: AbortSignal): Einordnung {
  if (signal?.aborted) return 'abbruch';
  const status = err instanceof AnbieterFehler ? err.status : undefined;
  if (status === undefined) return 'voruebergehend'; // Netz, DNS, Timeout ohne Antwort
  if (status === 401 || status === 402 || status === 403) return 'endgueltig';
  if (status === 408 || status === 429 || status >= 500) return 'voruebergehend';
  return 'anfrage';
}

// ---- Gesundheitstabelle -----------------------------------------------------------------

export interface Gesundheit {
  fehlerInFolge: number;
  stufe: number;        // wie oft ohne Erfolg dazwischen gesperrt wurde (0 = nie)
  gesperrtBis: number;  // ms; 0 = frei
  letzterFehler: string;
  probeLaeuft: boolean; // nach Ablauf einer Sperre ist gerade ein Probeversuch unterwegs
}

export type Zugang = 'frei' | 'gesperrt' | 'probe laeuft';

export interface TabellenOptionen {
  uhr?: () => number;
  schwelle?: number;     // vorübergehende Fehler in Folge bis zur Sperre
  leiterMs?: number[];   // Sperrdauer je Stufe
}

const MINUTE = 60_000;

export class Gesundheitstabelle {
  private eintraege = new Map<string, Gesundheit>();
  readonly uhr: () => number;
  private schwelle: number;
  private leiterMs: number[];

  constructor(opt: TabellenOptionen = {}) {
    this.uhr = opt.uhr ?? Date.now;
    this.schwelle = opt.schwelle ?? 3;
    this.leiterMs = opt.leiterMs ?? [1 * MINUTE, 5 * MINUTE, 30 * MINUTE];
    if (this.schwelle < 1 || this.leiterMs.length === 0) throw new Error('schwelle >= 1 und mindestens eine Leiterstufe');
  }

  private eintrag(name: string): Gesundheit {
    let g = this.eintraege.get(name);
    if (!g) { g = { fehlerInFolge: 0, stufe: 0, gesperrtBis: 0, letzterFehler: '', probeLaeuft: false }; this.eintraege.set(name, g); }
    return g;
  }

  gesperrt(name: string): boolean {
    return this.uhr() < (this.eintraege.get(name)?.gesperrtBis ?? 0);
  }

  // Vor jedem Versuch: darf die Kette den Anbieter jetzt rufen? Ist eine Sperre abgelaufen
  // (stufe > 0, noch kein Erfolg seitdem), bekommt genau ein Aufrufer 'frei' und hält damit den
  // Probeversuch; alle anderen bekommen 'probe laeuft', bis erfolg, fehler oder freigeben kommt.
  zugang(name: string): Zugang {
    const g = this.eintraege.get(name);
    if (!g) return 'frei';
    if (this.uhr() < g.gesperrtBis) return 'gesperrt';
    if (g.stufe === 0) return 'frei';
    if (g.probeLaeuft) return 'probe laeuft';
    g.probeLaeuft = true;
    return 'frei';
  }

  // Versuch ohne Urteil beendet (Anfragefehler, Abbruch, Aufrufer hört auf): Probe freigeben.
  freigeben(name: string): void {
    const g = this.eintraege.get(name);
    if (g) g.probeLaeuft = false;
  }

  erfolg(name: string): void {
    const g = this.eintrag(name);
    g.fehlerInFolge = 0; g.stufe = 0; g.gesperrtBis = 0; g.letzterFehler = ''; g.probeLaeuft = false;
  }

  // Gibt zurück, ob der Anbieter jetzt gesperrt wurde.
  fehler(name: string, art: 'endgueltig' | 'voruebergehend', meldung: string): boolean {
    const g = this.eintrag(name);
    g.probeLaeuft = false;
    g.fehlerInFolge++;
    g.letzterFehler = meldung.slice(0, 200);
    // Probeversuch nach einer Sperre (stufe > 0) zählt wie ein endgültiger Fehler: Der Anbieter
    // hat schon einmal N-mal versagt, noch einmal N Versuche abzuwarten wäre verschenkt.
    const sperren = art === 'endgueltig' || g.stufe > 0 || g.fehlerInFolge >= this.schwelle;
    if (!sperren) return false;
    const dauer = this.leiterMs[Math.min(g.stufe, this.leiterMs.length - 1)];
    g.stufe++;
    g.gesperrtBis = this.uhr() + dauer;
    g.fehlerInFolge = 0;
    return true;
  }

  schnappschuss(): Record<string, Gesundheit> {
    return Object.fromEntries([...this.eintraege].map(([k, v]) => [k, { ...v }]));
  }
}

// Eine Tabelle für den ganzen Prozess. Ketten, die ohne eigene Tabelle gebaut werden, teilen sie.
export const prozessTabelle = new Gesundheitstabelle();

// ---- Kette ------------------------------------------------------------------------------

export interface Kette {
  chat(req: ChatRequest): Promise<{ text: string; anbieter: string }>;
  stream(req: ChatRequest): AsyncGenerator<string, string, undefined>; // Rückgabewert: Anbieter
}

export function baueKette(anbieter: Anbieter[], tabelle: Gesundheitstabelle = prozessTabelle): Kette {
  if (anbieter.length === 0) throw new Error('Kette ohne Anbieter');

  // Gemeinsame Fehlerbehandlung: true = nächsten Anbieter versuchen, sonst wirft sie.
  function behandle(a: Anbieter, err: unknown, req: ChatRequest, gruende: string[]): true {
    const art = einordnen(err, req.signal);
    if (art === 'abbruch' || art === 'anfrage') throw err;
    const meldung = err instanceof Error ? err.message : String(err);
    tabelle.fehler(a.name, art, meldung);
    gruende.push(`${a.name}: ${meldung}`);
    return true;
  }

  function leer(gruende: string[]): never {
    const sperren = anbieter.map(a => tabelle.schnappschuss()[a.name]?.gesperrtBis ?? 0).filter(t => t > tabelle.uhr());
    throw new KetteLeer(gruende, sperren.length ? Math.min(...sperren) : undefined);
  }

  return {
    async chat(req) {
      const gruende: string[] = [];
      for (const a of anbieter) {
        const zugang = tabelle.zugang(a.name);
        if (zugang !== 'frei') { gruende.push(`${a.name}: ${zugang}`); continue; }
        try {
          const text = await a.chat(req);
          tabelle.erfolg(a.name);
          return { text, anbieter: a.name };
        } catch (err) {
          behandle(a, err, req, gruende);
        } finally {
          tabelle.freigeben(a.name); // nach erfolg/fehler ohne Wirkung, sonst Probe zurückgeben
        }
      }
      return leer(gruende);
    },

    async *stream(req) {
      const gruende: string[] = [];
      for (const a of anbieter) {
        if (!a.stream) { gruende.push(`${a.name}: kann nicht streamen`); continue; }
        const zugang = tabelle.zugang(a.name);
        if (zugang !== 'frei') { gruende.push(`${a.name}: ${zugang}`); continue; }
        let schonGeliefert = false;
        try {
          for await (const teil of a.stream(req)) {
            schonGeliefert = true;
            yield teil;
          }
          tabelle.erfolg(a.name);
          return a.name;
        } catch (err) {
          if (schonGeliefert) {
            // Der Aufrufer hat schon Text. Fehler zählen (der Anbieter war schuld), aber nicht
            // wechseln: Ein zweiter Anbieter finge von vorn an.
            const art = einordnen(err, req.signal);
            if (art === 'endgueltig' || art === 'voruebergehend') {
              tabelle.fehler(a.name, art, err instanceof Error ? err.message : String(err));
            }
            throw err;
          }
          behandle(a, err, req, gruende);
        } finally {
          // Auch wenn der Aufrufer mitten im Stream aufhört (break, return): Probe zurückgeben.
          tabelle.freigeben(a.name);
        }
      }
      return leer(gruende);
    },
  };
}

// ---- Prüfung: Fake-Anbieter und Fake-Uhr -------------------------------------------------

function fakeUhr() {
  let jetzt = 1_000_000;
  return { uhr: () => jetzt, vor: (ms: number) => { jetzt += ms; } };
}

// Antwortet nach einem Drehbuch: pro Aufruf der nächste Eintrag (Zahl = Statuscode werfen,
// 'netz' = Netzfehler, Text = Antwort). Der letzte Eintrag wiederholt sich.
function fakeAnbieter(name: string, drehbuch: (number | 'netz' | string)[]) {
  let i = 0;
  const aufrufe = { anzahl: 0 };
  const naechster = () => drehbuch[Math.min(i++, drehbuch.length - 1)];
  const auswerten = (schritt: number | 'netz' | string): string => {
    aufrufe.anzahl++;
    if (typeof schritt === 'number') throw new AnbieterFehler(`${name} ${schritt}`, schritt);
    if (schritt === 'netz') throw new AnbieterFehler(`${name} ECONNRESET`);
    return schritt;
  };
  const a: Anbieter = {
    name,
    chat: async () => auswerten(naechster()),
    async *stream() {
      const text = auswerten(naechster());
      for (const wort of text.split(' ')) yield wort;
    },
  };
  return { a, aufrufe };
}

// Liefert zwei Teile und bricht dann mit einem Netzfehler ab.
function abbrechenderStream(name: string): Anbieter & { aufrufe: number } {
  const a = {
    name,
    aufrufe: 0,
    chat: async () => 'ganz',
    async *stream() {
      a.aufrufe++;
      yield 'Hallo';
      yield 'Welt';
      throw new AnbieterFehler(`${name} Verbindung weg`);
    },
  };
  return a;
}

const anfrage: ChatRequest = { model: 'm', messages: [{ role: 'user', content: 'hi' }] };

test('402 sperrt sofort, 429 erst nach N in Folge; Kette wechselt jeweils weiter', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr, schwelle: 3 });
  const leer = fakeAnbieter('leer', [402]);
  const voll = fakeAnbieter('voll', [429]);
  const lokal = fakeAnbieter('lokal', ['ok']);
  const kette = baueKette([leer.a, voll.a, lokal.a], tab);

  assert.deepEqual(await kette.chat(anfrage), { text: 'ok', anbieter: 'lokal' });
  assert.equal(tab.gesperrt('leer'), true, '402 sperrt beim ersten Mal');
  assert.equal(tab.gesperrt('voll'), false, 'ein 429 sperrt noch nicht');

  await kette.chat(anfrage);
  assert.equal(tab.gesperrt('voll'), false, 'zwei 429 sperren noch nicht');
  await kette.chat(anfrage);
  assert.equal(tab.gesperrt('voll'), true, 'drittes 429 in Folge sperrt');

  assert.equal(leer.aufrufe.anzahl, 1, 'gesperrter Anbieter wird nicht mehr gerufen');
  assert.equal(voll.aufrufe.anzahl, 3);
  await kette.chat(anfrage);
  assert.equal(voll.aufrufe.anzahl, 3);
  assert.equal(lokal.aufrufe.anzahl, 4);
});

test('Erfolg zwischendurch setzt den Zähler zurück', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr, schwelle: 3 });
  const wackel = fakeAnbieter('wackel', [500, 'netz', 'ok', 503, 500, 'ok']);
  const kette = baueKette([wackel.a, fakeAnbieter('reserve', ['r']).a], tab);
  for (let i = 0; i < 6; i++) await kette.chat(anfrage);
  assert.equal(tab.gesperrt('wackel'), false, 'nie 3 Fehler in Folge');
  assert.equal(tab.schnappschuss().wackel.fehlerInFolge, 0);
});

test('Abkühl-Leiter 1/5/30 min: Sperre läuft ab, Probeversuch, nächste Stufe, Erfolg setzt zurück', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr, schwelle: 3 });
  // 402 viermal, dann wieder Guthaben
  const p = fakeAnbieter('p', [402, 402, 402, 402, 'wieder da']);
  const kette = baueKette([p.a, fakeAnbieter('reserve', ['r']).a], tab);

  const erwartet = [1, 5, 30, 30].map(m => m * MINUTE);
  for (const dauer of erwartet) {
    await kette.chat(anfrage);
    const bis = tab.schnappschuss().p.gesperrtBis;
    assert.equal(bis - u.uhr(), dauer);
    u.vor(dauer - 1);
    assert.equal(tab.gesperrt('p'), true, 'kurz vor Ablauf noch gesperrt');
    assert.equal((await kette.chat(anfrage)).anbieter, 'reserve');
    u.vor(1);
    assert.equal(tab.gesperrt('p'), false, 'Sperre abgelaufen');
  }
  assert.deepEqual(await kette.chat(anfrage), { text: 'wieder da', anbieter: 'p' });
  assert.deepEqual(tab.schnappschuss().p, { fehlerInFolge: 0, stufe: 0, gesperrtBis: 0, letzterFehler: '', probeLaeuft: false });
});

test('Probeversuch nach Ablauf: ein einziger 429 sperrt sofort wieder (nächste Stufe)', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr, schwelle: 3 });
  const p = fakeAnbieter('p', [429]);
  const kette = baueKette([p.a, fakeAnbieter('reserve', ['r']).a], tab);
  for (let i = 0; i < 3; i++) await kette.chat(anfrage);
  assert.equal(tab.schnappschuss().p.stufe, 1);
  u.vor(MINUTE);
  await kette.chat(anfrage);
  assert.equal(tab.gesperrt('p'), true);
  assert.equal(tab.schnappschuss().p.gesperrtBis - u.uhr(), 5 * MINUTE);
});

// Frist: ohne Begrenzung der Probe würde der zweite Aufruf am hängenden p warten.
test('Probeversuch nach Ablauf: parallele Aufrufe bekommen ihn nur einmal', { timeout: 2000 }, async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr, schwelle: 1 });
  let p402 = true;
  let loslassen!: (t: string) => void;
  const probe = { aufrufe: 0 };
  const p: Anbieter = {
    name: 'p',
    chat: async () => {
      probe.aufrufe++;
      if (p402) throw new AnbieterFehler('p 402', 402);
      return new Promise<string>(res => { loslassen = res; });
    },
  };
  const reserve = fakeAnbieter('reserve', ['r']);
  const kette = baueKette([p, reserve.a], tab);
  await kette.chat(anfrage); // sperrt p (Stufe 1)
  u.vor(MINUTE);
  p402 = false;

  const erster = kette.chat(anfrage);            // hält die Probe, wartet auf p
  const zweiter = await kette.chat(anfrage);     // parallel: darf p nicht auch probieren
  const dritter = await kette.chat(anfrage);
  assert.equal(zweiter.anbieter, 'reserve');
  assert.equal(dritter.anbieter, 'reserve');
  assert.equal(tab.zugang('p'), 'probe laeuft');
  assert.equal(probe.aufrufe, 2, 'ein Aufruf beim Sperren, genau ein Probeversuch');
  loslassen('zurück');
  assert.deepEqual(await erster, { text: 'zurück', anbieter: 'p' });
  assert.equal(tab.zugang('p'), 'frei');
  assert.equal(tab.schnappschuss().p.stufe, 0);
});

test('Probeversuch ohne Urteil (Anfragefehler, Abbruch im Stream) gibt die Probe frei', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr, schwelle: 1 });
  const p = fakeAnbieter('p', [402, 400, 'a b c', 'ok']);
  const kette = baueKette([p.a, fakeAnbieter('reserve', ['r']).a], tab);
  await kette.chat(anfrage);
  u.vor(MINUTE);
  await assert.rejects(kette.chat(anfrage), { status: 400 });
  assert.equal(tab.schnappschuss().p.probeLaeuft, false, 'nach 400 wieder frei');
  for await (const t of kette.stream(anfrage)) { assert.equal(t, 'a'); break; } // Aufrufer hört auf
  assert.equal(tab.schnappschuss().p.probeLaeuft, false, 'nach break wieder frei');
  assert.equal(tab.schnappschuss().p.stufe, 1, 'kein Urteil: Stufe bleibt');
  assert.deepEqual(await kette.chat(anfrage), { text: 'ok', anbieter: 'p' });
});

test('Zustand überlebt den Neubau der Kette (gleiche Tabelle, neue Reihenfolge)', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr });
  const leer = fakeAnbieter('leer', [402]);
  const lokal = fakeAnbieter('lokal', ['ok']);
  await baueKette([leer.a, lokal.a], tab).chat(anfrage);
  const neu = baueKette([lokal.a, leer.a], tab);
  assert.equal(tab.gesperrt('leer'), true);
  await neu.chat(anfrage);
  assert.equal(leer.aufrufe.anzahl, 1);
});

test('Anfragefehler (400) und Abbruch durch den Aufrufer: kein Wechsel, nichts gezählt', async () => {
  const tab = new Gesundheitstabelle({ uhr: fakeUhr().uhr });
  const kaputt = fakeAnbieter('kaputt', [400]);
  const reserve = fakeAnbieter('reserve', ['r']);
  await assert.rejects(baueKette([kaputt.a, reserve.a], tab).chat(anfrage), { status: 400 });
  assert.equal(reserve.aufrufe.anzahl, 0);
  assert.equal(tab.schnappschuss().kaputt, undefined);

  const ac = new AbortController();
  const langsam: Anbieter = { name: 'langsam', chat: async () => { ac.abort(); throw new AnbieterFehler('abgebrochen'); } };
  await assert.rejects(baueKette([langsam, reserve.a], tab).chat({ ...anfrage, signal: ac.signal }), /abgebrochen/);
  assert.equal(reserve.aufrufe.anzahl, 0);
  assert.equal(tab.schnappschuss().langsam, undefined);
});

test('Alle gesperrt: KetteLeer mit Gründen und frühester Freigabe', async () => {
  const u = fakeUhr();
  const tab = new Gesundheitstabelle({ uhr: u.uhr });
  const kette = baueKette([fakeAnbieter('a', [402]).a, fakeAnbieter('b', [401]).a], tab);
  await assert.rejects(kette.chat(anfrage), (e: unknown) => e instanceof KetteLeer && e.gruende.length === 2);
  await assert.rejects(kette.chat(anfrage), (e: unknown) =>
    e instanceof KetteLeer && e.freiAb === u.uhr() + MINUTE && e.gruende.every(g => g.endsWith('gesperrt')));
});

test('Stream: Wechsel vor dem ersten Ereignis (402, 429), Text kommt vom dritten', async () => {
  const tab = new Gesundheitstabelle({ uhr: fakeUhr().uhr });
  const kette = baueKette([fakeAnbieter('leer', [402]).a, fakeAnbieter('voll', [429]).a, fakeAnbieter('lokal', ['eins zwei drei']).a], tab);
  const teile: string[] = [];
  const it = kette.stream(anfrage);
  let r = await it.next();
  while (!r.done) { teile.push(r.value); r = await it.next(); }
  assert.deepEqual(teile, ['eins', 'zwei', 'drei']);
  assert.equal(r.value, 'lokal');
  assert.equal(tab.gesperrt('leer'), true);
  assert.equal(tab.schnappschuss().voll.fehlerInFolge, 1);
});

test('Stream: Abbruch mitten im Stream wird durchgereicht, kein Wechsel nach dem ersten Token', async () => {
  const tab = new Gesundheitstabelle({ uhr: fakeUhr().uhr, schwelle: 3 });
  const bricht = abbrechenderStream('bricht');
  const reserve = fakeAnbieter('reserve', ['nie gebraucht']);
  const kette = baueKette([fakeAnbieter('leer', [402]).a, bricht, reserve.a], tab);
  const teile: string[] = [];
  await assert.rejects(async () => { for await (const t of kette.stream(anfrage)) teile.push(t); }, /Verbindung weg/);
  assert.deepEqual(teile, ['Hallo', 'Welt'], 'nur der Anfang des abgebrochenen Anbieters, nichts doppelt');
  assert.equal(reserve.aufrufe.anzahl, 0, 'Reserve wurde nach dem ersten Token nicht mehr gefragt');
  assert.equal(tab.schnappschuss().bricht.fehlerInFolge, 1, 'Abbruch zählt als vorübergehender Fehler');
  assert.equal(bricht.aufrufe, 1);
});

test('Standard: Ketten ohne eigene Tabelle teilen die Prozesstabelle', async () => {
  const name = `geteilt-${process.pid}`;
  await baueKette([fakeAnbieter(name, [402]).a, fakeAnbieter('x', ['ok']).a]).chat(anfrage);
  assert.equal(prozessTabelle.gesperrt(name), true);
});
