/*
 * Strategie-Muster: deterministische Gates zuerst, dann austauschbare Strategie, Dreiwert-Urteil
 * Wozu:      Eine Entscheidung ("passt diese Stellenanzeige?") kann billig per Regex oder teuer per
 *            Sprachmodell getroffen werden. Beide Wege sollen austauschbar sein und dasselbe Ergebnis
 *            liefern; eindeutige Fälle sollen den teuren Weg gar nicht erst erreichen; und ein Fehler
 *            darf nie dazu führen, dass etwas still aussortiert wird.
 * Ablauf:    1. decide() prüft zuerst deterministische Gates (hier: Ausschlusswörter im Titel).
 *               Treffer -> sofort 'filtered_out', die Strategie wird nicht aufgerufen.
 *            2. Sonst ruft decide() die gewählte FilterStrategy auf (Regex oder Modell).
 *            3. Jede Strategie liefert dieselbe Decision: matched | uncertain | filtered_out (+ Grund).
 *            4. Die Modell-Strategie lässt das Modell nur Einzelkriterien mit ja/nein/unsicher
 *               beantworten; die Abbildung auf die Entscheidung macht Code (mapJudgment).
 *            5. Ungültige Antwort oder Fehler -> 'uncertain' (Prüfstapel für den Menschen), nie Ablehnung.
 * Herkunft:  eigenes Projekt (privat): lib/filter-decide.ts, lib/filter-types.ts, lib/filter-regex.ts,
 *            lib/filter-nimble.ts, lib/filter-judgment.ts, lib/title-filter.ts;
 *            eigenes Projekt (privat)/tools/scrape-to-mail: lib/filter-decide.ts, lib/filter-llm.ts
 * Braucht:   nichts (geprüft mit Node 22, tsc 6). Das Modell ist hier eine eingesetzte Funktion.
 * Starten:   node strategie-mit-vorgelagerten-gates.ts
 * Geprüft:   ja, am 2026-11-15 mit node strategie-mit-vorgelagerten-gates.ts und tsc --noEmit --strict
 */

interface Posting {
  title: string;
  text: string;
}

// Dreiwert-Urteil. Dieses Urteil getrennt vom Arbeitsstatus des Datensatzes speichern
// (z. B. Feld `fit` neben `status: new | reviewed | sent`): sonst überschreibt der nächste
// Arbeitsschritt, WARUM etwas im Stapel gelandet ist.
interface Decision {
  status: 'matched' | 'uncertain' | 'filtered_out';
  rejectedBy?: string; // nachvollziehbarer Grund, nur bei filtered_out
}

interface FilterStrategy {
  readonly name: string;
  decide(posting: Posting): Promise<Decision>;
}

// ---------- Gate: billig, deterministisch, für alle Strategien gleich ----------
const HARD_EXCLUDE = ['senior', 'lead', 'principal'];

function titleGate(title: string): Decision | null {
  // In Wörter zerlegen und includes() pro Wort: findet auch Zusammensetzungen ("Seniorentwickler"),
  // aber nicht quer über Wortgrenzen.
  const tokens = title.toLowerCase().split(/[^a-zäöüß]+/).filter(Boolean);
  const term = HARD_EXCLUDE.find((t) => tokens.some((token) => token.includes(t)));
  return term ? { status: 'filtered_out', rejectedBy: `Titel enthält '${term}'` } : null;
}

// ---------- Strategie 1: Regex (offline, sofort) ----------
const regexStrategy: FilterStrategy = {
  name: 'regex',
  async decide(posting) {
    const years = /mindestens (\d+) jahre/i.exec(posting.text);
    if (years && Number(years[1]) >= 3) {
      return { status: 'filtered_out', rejectedBy: `Erfahrung: '${years[0]}'` };
    }
    if (/\bjunior\b|berufseinsteiger/i.test(posting.text)) return { status: 'matched' };
    // Kniff: Die Regex-Strategie lehnt nur ab, was sie SICHER erkennt. Alles andere ist
    // 'uncertain', nicht 'filtered_out'. Lieber ein Stapel zum Durchsehen als verlorene Treffer.
    return { status: 'uncertain' };
  },
};

// ---------- Strategie 2: Modell urteilt über Einzelkriterien, Code entscheidet ----------
type Tri = 'ja' | 'nein' | 'unsicher';
interface Judgment {
  relevantRole: Tri;
  needsSeniorExperience: Tri;
}

/** Schickt den Text ans Modell und liefert dessen rohe Antwort. Eingesetzt, damit Tests kein Modell brauchen. */
type Judge = (posting: Posting) => Promise<unknown>;

const isTri = (v: unknown): v is Tri => v === 'ja' || v === 'nein' || v === 'unsicher';

// Die Antwort eines Modells ist eine fremde Eingabe: strikt prüfen, nichts annehmen.
function parseJudgment(raw: unknown): Judgment | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  return isTri(r.relevantRole) && isTri(r.needsSeniorExperience)
    ? { relevantRole: r.relevantRole, needsSeniorExperience: r.needsSeniorExperience }
    : null;
}

// Kriterien -> Entscheidung, als reine Funktion. Das Modell sagt nie "ablehnen"; es beantwortet
// Fragen, und diese Tabelle hier bleibt lesbar, testbar und ohne Prompt-Änderung anpassbar.
function mapJudgment(j: Judgment | null): Decision {
  if (!j) return { status: 'uncertain' }; // keine gültige Antwort: nie ablehnen
  if (j.relevantRole === 'nein') return { status: 'filtered_out', rejectedBy: 'Rolle passt nicht' };
  if (j.needsSeniorExperience === 'ja') return { status: 'filtered_out', rejectedBy: 'Erfahrung gefordert' };
  if (j.relevantRole === 'ja' && j.needsSeniorExperience === 'nein') return { status: 'matched' };
  return { status: 'uncertain' }; // irgendwo 'unsicher'
}

function createModelStrategy(judge: Judge, retries = 1): FilterStrategy {
  return {
    name: 'model',
    async decide(posting) {
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const judgment = parseJudgment(await judge(posting));
          if (judgment) return mapJudgment(judgment);
          // ungültige Form: einmal wiederholen
        } catch {
          // Netz- oder Serverfehler: ebenfalls wiederholen. In echt hier loggen.
        }
      }
      return mapJudgment(null);
    },
  };
}

// ---------- Orchestrator ----------
async function decide(posting: Posting, strategy: FilterStrategy): Promise<Decision> {
  return titleGate(posting.title) ?? strategy.decide(posting);
}

/** Auswahl per Einstellung; unbekannter Wert wirft sofort, statt still auf einen Standard zu fallen. */
function resolveStrategy(mode: string, judge: Judge): FilterStrategy {
  if (mode === 'regex') return regexStrategy;
  if (mode === 'model') return createModelStrategy(judge);
  throw new Error(`Ungültiger Modus '${mode}'. Erlaubt: regex, model`);
}

// --- Demo ---
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// In main() verpackt: top-level await geht nur in ES-Modulen (package.json "type": "module" oder .mts).
async function main(): Promise<void> {
  let calls = 0;
  const answers: unknown[] = [];
  const fakeJudge: Judge = async () => {
    calls++;
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const model = resolveStrategy('model', fakeJudge);

  // 1. Gate greift: das Modell wird nicht aufgerufen.
  const senior = await decide({ title: 'Senior Developer', text: '' }, model);
  check(senior.status === 'filtered_out' && calls === 0, 'Gate spart den Modellaufruf');

  // 2. Gültige Antwort -> Code bildet ab.
  answers.push({ relevantRole: 'ja', needsSeniorExperience: 'nein' });
  check((await decide({ title: 'Developer', text: '' }, model)).status === 'matched', 'matched');
  answers.push({ relevantRole: 'ja', needsSeniorExperience: 'unsicher' });
  check((await decide({ title: 'Developer', text: '' }, model)).status === 'uncertain', 'unsicher bleibt unsicher');

  // 3. Erst kaputt, dann gültig: der zweite Versuch zählt.
  calls = 0;
  answers.push('kein JSON', { relevantRole: 'nein', needsSeniorExperience: 'nein' });
  const retried = await decide({ title: 'Koch', text: '' }, model);
  check(retried.status === 'filtered_out' && calls === 2, 'einmal wiederholt');

  // 4. Zweimal Fehler -> uncertain, NIE filtered_out.
  answers.push(new Error('Verbindung weg'), { relevantRole: 'vielleicht' });
  check((await decide({ title: 'Developer', text: '' }, model)).status === 'uncertain', 'Fehler lehnt nie ab');

  // 5. Dieselbe Decision-Form aus der Regex-Strategie.
  const regex = resolveStrategy('regex', fakeJudge);
  check((await decide({ title: 'Dev', text: 'Mindestens 5 Jahre Erfahrung' }, regex)).status === 'filtered_out', 'regex lehnt Sicheres ab');
  check((await decide({ title: 'Dev', text: 'Junior willkommen' }, regex)).status === 'matched', 'regex matched');
  check((await decide({ title: 'Dev', text: 'Wir suchen dich' }, regex)).status === 'uncertain', 'regex: unklar = unsicher');
  console.log('ok');
}

main().catch((e) => {
  console.error(e);
  throw e;
});
