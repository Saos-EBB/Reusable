/*
 * SQL-Injection-Regressionsprobe gegen die eigene API (Quote-Paar, boolesches Paar, Rauschfilter)
 *
 * Wozu:      Ein Regressionstest, der jeden Such-/Filter-Parameter der eigenen API einmal mit wenigen,
 *            nur lesenden Anfragen abklopft. Er schlägt an, wenn jemand ein `WHERE x = '${wert}'`
 *            einbaut statt zu binden, und bleibt bei gebundenen Parametern still. Kein Scanner für
 *            fremde Seiten: Ziel nur localhost oder ausdrücklich erlaubte eigene Hosts, nur GET.
 * Ablauf:    1. Baseline zweimal mit dem normalen Wert (Status, Länge, Hash, Zeit). Vor dem Hash
 *               nimmt eine Rauschmaske Zeitstempel und CSRF-Token heraus; spiegelt die Antwort den
 *               gesendeten Wert, wird dort der normale Wert eingesetzt (Echo ist kein Unterschied und
 *               kein Fund). Weichen die zwei Läufe trotzdem ab, ist die Baseline instabil.
 *            2. Quote-Paar: Wert+' gegen Wert+''. Gesucht werden Fehlertexte je Engine (Postgres,
 *               MySQL, SQLite, MSSQL, Oracle), die nicht schon in der Baseline stehen und nicht aus
 *               dem eigenen Echo stammen. Fehler nur bei ' = starker Fund, bei beiden = mittel
 *               (typisch Zahl-Kontext). Eine 500 ohne SQL-Text zählt nicht als Fund.
 *            3. Boolesches Paar, je als Text- und Zahlvariante: Wert' AND '1'='1 gegen Wert' AND '1'='2
 *               bzw. Wert AND 1=1 gegen Wert AND 1=2, jede Anfrage zweimal. Fund nur, wenn die
 *               Baseline stabil ist, „wahr“ wie die Baseline aussieht, „falsch“ anders, und beide
 *               Wiederholungen dasselbe liefern.
 *            4. Urteil: vulnerable (mit Beleg je Fund), not_vulnerable oder inconclusive (Baseline
 *               instabil, Netzfehler, nur eine generische 500 beim einzelnen Quote).
 * Herkunft:  Saos' eigener Code/eigene Notizen: artex-knowledge docs/classes/sqli.md (Erkennung,
 *            Probe-Idee: Baseline, Quote-Paar (nur `'`, ohne `"`), boolesches Paar und Urteil/Beleg;
 *            Payload-Paare), knowledge/sqli.json, methodology.md
 *            („Baseline immer“, „Echo ist kein Fund“, Clean-Gegenprobe). Die Testpayloads
 *            (' / '' / AND 1=1 / AND 1=2) und die Fehlertexte der Datenbanken sind Allgemeingut.
 *            Nur verlinkt, nichts übernommen: OWASP SQL Injection Prevention Cheat Sheet
 *            https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html
 *            (CC BY-SA 4.0) und PortSwigger https://portswigger.net/web-security/sql-injection.
 * Braucht:   Node ab 22.18 (fetch, node:crypto, .ts ohne Build). Der Test dazu braucht node:sqlite
 *            (ab 22.13 ohne Flag); die Postgres-Variante im Test zusätzlich `npm i pg` und eine
 *            Wegwerf-Datenbank.
 * Starten:   node --test sqli-regressionsprobe.test.ts
 *            Mit Postgres: SQLI_PG_URL=postgres://postgres:wegwerf@127.0.0.1:55429/postgres node --test sqli-regressionsprobe.test.ts
 *            (legt Schema demo_sqli an und löscht es danach)
 *            Im eigenen Projekt: `await sqliProbe({ url: 'http://127.0.0.1:3000/api/produkte', parameter: 'kategorie', wert: 'werkzeug' })`
 *            je Parameter in einem Test, Erwartung `urteil !== 'vulnerable'`.
 * Geprüft:   ja, am 2026-12-17 mit node --test sqli-regressionsprobe.test.ts, node:sqlite in-memory:
 *            9 Tests grün unter Node 26.15 und Node 22.24 (dort nur die Warnung, dass SQLite
 *            experimentell ist). Zusätzlich mit SQLI_PG_URL gegen postgres:17-alpine im Wegwerf-Container
 *            (Node 26.15, PostgreSQL 17.12, pg 8.23.1): 11 Tests grün, Schema demo_sqli danach weg.
 *            tsc 7.0 --noEmit --strict ohne Meldungen. Die Untergrenze 22.18 stammt aus der Node-Doku
 *            (.ts ohne Flag), gelaufen ist nur 22.24. Nicht gegen MySQL, MSSQL, Oracle: deren Regexe
 *            stammen aus den bekannten Fehlertexten, nicht aus einem Lauf.
 *
 * Fix, wenn sie anschlägt: Werte binden, Strukturteile per Whitelist, siehe
 *   db/indizes-abfragen/dynamischer-sql-filter-als-reine-funktion/ (eine Stelle, an der Eingaben ins SQL
 *   kommen, nur als Parameter) und db/mandanten-rls/rls-set-local-pinned-connection/ (RLS begrenzt den
 *   Schaden, verhindert aber keine Injection).
 *
 * Bewusst nicht gebaut:
 * - keine Kommentar-Probe (`'-- `, `'#`) und kein `"`-Quote: für einen Regressionstest genügen `'` und das
 *   boolesche Paar; wer `"`-gequotete Kontexte (MySQL ANSI, JSON) hat, ergänzt ein zweites Quote-Paar.
 * - keine zeitbasierte Probe (SLEEP/pg_sleep): langsam, wackelig im CI und für den eigenen Code unnötig,
 *   weil Quote- und boolesches Paar die Konkatenation schon zeigen.
 * - kein OR 1=1, keine UNION, keine Stacked Queries, keine Datenextraktion: die Probe soll nur zeigen,
 *   DASS die Struktur kippt, nicht was dahinter liegt. OR 1=1 träfe in schreibenden Pfaden alle Zeilen.
 * - kein POST/JSON-Body und keine Cookies/Header als Parameter (nur GET-Query); erweitern nur für
 *   Endpunkte, die sicher nichts schreiben.
 *
 * Fallstricke:
 * - Ein grünes Ergebnis heißt nur: diese zwei Muster kippen nicht. Es ersetzt kein Binden der Werte.
 * - Fehlertexte sieht die Probe nur, wenn die API sie ausliefert (z. B. im Testprofil). In Produktion
 *   sollte die API generische Fehler liefern; dann trägt das boolesche Paar allein.
 * - Typfehler wie Postgres „invalid input syntax for type integer“ oder MSSQL „Conversion failed“ sind
 *   absichtlich NICHT in den Regexen: die entstehen auch bei korrekt gebundenen Parametern.
 * - Endpunkte mit Zufallsanteil (Sortierung nach random(), Empfehlungen) bleiben instabil; dann eine
 *   eigene Rauschmaske mitgeben oder den Parameter mit festem Seed prüfen.
 */
import { createHash } from 'node:crypto';

export type Urteil = 'vulnerable' | 'not_vulnerable' | 'inconclusive';
export type Engine = 'postgres' | 'mysql' | 'sqlite' | 'mssql' | 'oracle' | 'unbekannt';

export interface Ziel {
  /** Endpunkt ohne den geprüften Parameter; weitere feste Query-Parameter dürfen drinstehen. */
  url: string;
  parameter: string;
  /** Normaler, gültiger Wert, mit dem der Endpunkt Treffer liefert. */
  wert: string;
  headers?: Record<string, string>;
}

export interface Optionen {
  /** Hosts außer localhost, die geprüft werden dürfen (nur eigene!). */
  erlaubteHosts?: string[];
  /** Ersetzt die Standard-Rauschmasken. Jede Regex braucht das g-Flag. */
  rauschMasken?: RegExp[];
  timeoutMs?: number;
  /** Pause zwischen Anfragen, schont Rate-Limits. */
  pauseMs?: number;
}

export interface Messung {
  payload: string;
  status: number; // 0 = Netzfehler/Zeitüberschreitung
  laenge: number; // Länge des normalisierten Bodys
  hash: string; // sha256 (16 Zeichen) des normalisierten Bodys
  ms: number;
  body: string; // normalisiert: Rauschen und Echo ersetzt
}

export interface Fund {
  variante: 'error' | 'boolean';
  staerke: 'stark' | 'mittel';
  engine?: Engine;
  kontext?: 'text' | 'zahl';
  beleg: Record<string, unknown>;
}

export interface Ergebnis {
  parameter: string;
  urteil: Urteil;
  funde: Fund[];
  hinweise: string[];
  anfragen: number;
  baseline: { stabil: boolean; status: number; laenge: number; hash: string };
}

// Fehlertexte, die nur der SQL-Parser erzeugt (Syntax, offene Quotes). In eigenen Regexen,
// aus den öffentlich dokumentierten Meldungen der Datenbanken. \\?" erlaubt Anführungszeichen, die in
// einer JSON-Antwort als \" escaped ankommen.
export const ENGINE_FEHLER: Array<{ engine: Engine; regex: RegExp }> = [
  { engine: 'postgres', regex: /unterminated quoted (string|identifier) at or near|syntax error at (or near|end of input)|PSQLException|pg_query\(\)/i },
  { engine: 'mysql', regex: /You have an error in your SQL syntax|check the manual that (corresponds|fits) to your (MySQL|MariaDB)|SQLSTATE\[42000\]/i },
  { engine: 'sqlite', regex: /unrecognized token:|near \\?"[^"]{0,80}\\?": syntax error|incomplete input|SQLITE_ERROR/i },
  { engine: 'mssql', regex: /Unclosed quotation mark (after|before) the character string|Incorrect syntax near/i },
  { engine: 'oracle', regex: /ORA-0(0933|1756|0923|0907|0921)\b|quoted string not properly terminated/i },
  { engine: 'unbekannt', regex: /SQLSTATE\[\w+\]|PDOException|JDBC[A-Za-z]*Exception|\bODBC\b.*\berror\b/i },
];

// Standard-Rauschen: ISO-Zeitstempel, Epoch-Millis in typischen Feldern, CSRF-/Nonce-Token
// in JSON und in versteckten Formularfeldern, Request-IDs.
export const STANDARD_RAUSCHMASKEN: RegExp[] = [
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g,
  /"(csrf[\w-]*|_csrf|xsrf[\w-]*|nonce|requestId|request_id|traceId|zeitMs|timestamp)"\s*:\s*("[^"]*"|\d+)/gi,
  /(?<=name="(?:csrf[\w-]*|_csrf|authenticity_token|_token)"\s+value=")[^"]*/gi,
];

const LOKAL = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Setzt überall, wo die Antwort den gesendeten Wert spiegelt (roh, URL-, JSON-, HTML-kodiert), den
 * normalen Wert ein. So sieht ein Echo von „werkzeug' AND '1'='1“ aus wie das Echo der Baseline,
 * und nichts, was nur aus der eigenen Eingabe stammt, kann eine Fehler-Regex treffen.
 */
export function ohneEcho(body: string, gesendet: string, normalerWert: string): string {
  if (!gesendet || gesendet === normalerWert) return body;
  const kodiert = (s: string) => [
    s,
    encodeURIComponent(s),
    JSON.stringify(s).slice(1, -1),
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;'),
  ];
  const ersatz = kodiert(normalerWert);
  // Längste Form zuerst, sonst bleiben Reste einer längeren Form stehen.
  const formen = kodiert(gesendet).map((f, i) => [f, ersatz[i]] as const).sort((a, b) => b[0].length - a[0].length);
  let out = body;
  for (const [f, e] of formen) out = out.split(f).join(e);
  return out;
}

export function normalisiere(body: string, gesendet: string, normalerWert: string, masken: RegExp[]): string {
  let out = ohneEcho(body, gesendet, normalerWert);
  for (const m of masken) out = out.replace(m, '<rausch>');
  return out;
}

/**
 * SQL-Fehlertext, der weder in der Baseline steht noch aus dem eigenen Echo stammt.
 * `body` muss schon normalisiert sein (ohneEcho): was nur durch das Echo passt, passt dann nicht mehr.
 */
export function sqlFehler(body: string, baselineBody: string): { engine: Engine; regex: string; auszug: string } | null {
  for (const { engine, regex } of ENGINE_FEHLER) {
    const m = regex.exec(body);
    if (!m) continue;
    if (regex.test(baselineBody)) continue; // stand schon ohne Payload da: kein Signal
    const von = Math.max(0, m.index - 200);
    return { engine, regex: regex.source, auszug: body.slice(von, m.index + m[0].length + 200) };
  }
  return null;
}

function pruefeZiel(ziel: Ziel, opt: Optionen): URL {
  const url = new URL(ziel.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`nur http/https: ${url.protocol}`);
  const erlaubt = LOKAL.has(url.hostname) || (opt.erlaubteHosts ?? []).includes(url.hostname);
  if (!erlaubt) throw new Error(`Host ${url.hostname} nicht erlaubt: nur gegen die eigene API (erlaubteHosts)`);
  return url;
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16);
}

export async function sqliProbe(ziel: Ziel, opt: Optionen = {}): Promise<Ergebnis> {
  const basis = pruefeZiel(ziel, opt);
  const masken = opt.rauschMasken ?? STANDARD_RAUSCHMASKEN;
  const timeoutMs = opt.timeoutMs ?? 10_000;
  let anfragen = 0;

  async function sende(payload: string): Promise<Messung> {
    if (anfragen > 0 && opt.pauseMs) await new Promise((r) => setTimeout(r, opt.pauseMs));
    anfragen++;
    const url = new URL(basis);
    url.searchParams.set(ziel.parameter, payload);
    const start = performance.now();
    try {
      // Nur GET, keine Weiterleitungen folgen: ein Redirect auf einen fremden Host wäre ein fremdes Ziel.
      const res = await fetch(url, { method: 'GET', headers: ziel.headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const roh = await res.text();
      const body = normalisiere(roh, payload, ziel.wert, masken);
      return { payload, status: res.status, laenge: body.length, hash: hash(`${res.status}\n${body}`), ms: Math.round(performance.now() - start), body };
    } catch {
      return { payload, status: 0, laenge: 0, hash: '', ms: Math.round(performance.now() - start), body: '' };
    }
  }

  const funde: Fund[] = [];
  const hinweise: string[] = [];
  const kurz = (m: Messung) => ({ payload: m.payload, status: m.status, laenge: m.laenge, hash: m.hash, ms: m.ms });

  // 1. Baseline zweimal
  const b1 = await sende(ziel.wert);
  const b2 = await sende(ziel.wert);
  if (b1.status === 0 || b2.status === 0) {
    return { parameter: ziel.parameter, urteil: 'inconclusive', funde, hinweise: ['Baseline nicht erreichbar (Netzfehler/Zeitüberschreitung)'], anfragen, baseline: { stabil: false, status: b1.status, laenge: b1.laenge, hash: b1.hash } };
  }
  const stabil = b1.hash === b2.hash;
  if (!stabil) hinweise.push('Baseline instabil: zwei gleiche Anfragen liefern Verschiedenes (Rauschmaske ergänzen); boolesches Paar übersprungen');

  // 2. Quote-Paar
  const q1 = await sende(`${ziel.wert}'`);
  const q2 = await sende(`${ziel.wert}''`);
  const f1 = sqlFehler(q1.body, b1.body);
  const f2 = sqlFehler(q2.body, b1.body);
  if (f1) {
    funde.push({
      variante: 'error',
      staerke: f2 ? 'mittel' : 'stark',
      engine: f1.engine,
      beleg: { quote: kurz(q1), doppelQuote: kurz(q2), baseline: kurz(b1), regex: f1.regex, auszug: f1.auszug },
    });
  } else if (q1.status >= 500 && q2.status < 500) {
    // Generische 500 ohne SQL-Text: kein Fund, aber auch kein „sauber“.
    hinweise.push(`einzelnes Quote → ${q1.status} ohne SQL-Text, doppeltes → ${q2.status}: verdächtig, aber kein Fund`);
  }
  if (q1.status === 0 || q2.status === 0) hinweise.push('Netzfehler beim Quote-Paar');

  // 3. Boolesches Paar als Text- und Zahlvariante, jede Anfrage zweimal
  if (stabil) {
    const paare: Array<{ kontext: 'text' | 'zahl'; wahr: string; falsch: string }> = [
      { kontext: 'text', wahr: `${ziel.wert}' AND '1'='1`, falsch: `${ziel.wert}' AND '1'='2` },
      { kontext: 'zahl', wahr: `${ziel.wert} AND 1=1`, falsch: `${ziel.wert} AND 1=2` },
    ];
    for (const p of paare) {
      const w1 = await sende(p.wahr);
      const w2 = await sende(p.wahr);
      const n1 = await sende(p.falsch);
      const n2 = await sende(p.falsch);
      if ([w1, w2, n1, n2].some((m) => m.status === 0)) {
        hinweise.push(`Netzfehler im booleschen Paar (${p.kontext})`);
        continue;
      }
      const reproduzierbar = w1.hash === w2.hash && n1.hash === n2.hash;
      const wahrWieBaseline = w1.hash === b1.hash;
      const falschAnders = n1.hash !== b1.hash;
      if (reproduzierbar && wahrWieBaseline && falschAnders) {
        funde.push({
          variante: 'boolean',
          staerke: 'stark',
          kontext: p.kontext,
          beleg: { baseline: kurz(b1), wahr: [kurz(w1), kurz(w2)], falsch: [kurz(n1), kurz(n2)] },
        });
      } else if (wahrWieBaseline && falschAnders && !reproduzierbar) {
        hinweise.push(`boolesches Paar (${p.kontext}) weicht ab, aber nicht reproduzierbar: kein Fund`);
      }
    }
  }

  const unsicher = hinweise.some((h) => h.startsWith('Baseline instabil') || h.startsWith('Netzfehler') || h.includes('verdächtig'));
  const urteil: Urteil = funde.length > 0 ? 'vulnerable' : unsicher ? 'inconclusive' : 'not_vulnerable';
  return { parameter: ziel.parameter, urteil, funde, hinweise, anfragen, baseline: { stabil, status: b1.status, laenge: b1.laenge, hash: b1.hash } };
}
