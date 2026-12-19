/*
 * Regex-Filter auf Satzebene mit konfigurierbaren Wortlisten und Entschärfern
 *
 * Wozu:      Einen Text ohne LLM danach bewerten, ob er eine harte Anforderung enthält (Beispiel:
 *            "mindestens 3 Jahre Berufserfahrung" in einer Stellenanzeige). Eine Zahl allein sagt nichts
 *            ("seit 20 Jahren am Markt"); erst der Satz drumherum entscheidet. Die Wortlisten liegen als
 *            JSON außerhalb des Codes und lassen sich ohne Deployment nachschärfen.
 * Ablauf:    1. Text klein schreiben und in Sätze zerlegen (Satzzeichen, Zeilenumbruch, Aufzählungszeichen).
 *            2. Satz mit Entschärfer ("idealerweise", "keine", ...) überspringen.
 *            3. Enthält der Satz eine harte Phrase ("mehrjährige"), ist das ein Treffer.
 *            4. Sonst: nur wenn ein Kontextwort ("erfahrung") im Satz steht, die Jahreszahl herausziehen
 *               (Bereich "3-5" zuerst, untere Zahl zählt) und mit der Schwelle vergleichen.
 *            5. Kein Satz hat getroffen -> nicht disqualifiziert (im Zweifel durchlassen).
 * Herkunft:  eigenes Projekt (privat): lib/experience-regex.ts, config/experience-rules.json, Test test/experience-regex.test.ts
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node regex-filter-satzbasiert.ts
 * Geprüft:   ja, am 2026-11-15 mit node regex-filter-satzbasiert.ts und tsc --noEmit --strict
 */

interface FilterRules {
  minYears: number;
  contextWords: string[]; // die Zahl zählt nur, wenn eines davon im selben Satz steht
  hardPhrases: string[]; // genügen sich selbst, auch ohne Zahl
  softeners: string[]; // "optional"- und Verneinungsmarker: entschärfen den ganzen Satz
}

// Im Projekt liegt das als eigene JSON-Datei im config-Ordner. Alles klein geschrieben,
// weil gegen den klein geschriebenen Text verglichen wird.
const RULES_JSON = `{
  "minYears": 3,
  "contextWords": ["erfahrung", "experience"],
  "hardPhrases": ["mehrjährige", "langjährige", "proven experience"],
  "softeners": ["von vorteil", "wünschenswert", "idealerweise", "nice to have",
                "keine", "ohne", "nicht erforderlich", "erste erfahrung"]
}`;

interface FilterResult {
  disqualified: boolean;
  matched?: string; // die Fundstelle, damit man später nachvollziehen kann, warum
}

// Reihenfolge ist entscheidend: der Bereich "3-5 Jahre" MUSS vor der einfachen Regel geprüft werden.
// Die einfache Regel findet in "3-5 Jahre" sonst "5 Jahre", also die obere statt der unteren Grenze.
// \d{1,2}: Jahreszahlen wie "ab 2020" sind keine Erfahrungsjahre (das Original nahm jede Ziffernfolge).
const YEAR_PATTERNS: RegExp[] = [
  /(\d{1,2})\s*[-–]\s*\d{1,2}\s*\+?\s*(?:jahr\w*|years?)/, // "3-5 jahre": Gruppe 1 = untere Zahl
  /(\d{1,2})\s*\+\s*(?:jahr\w*|years?)/, // "3+ jahre"
  /\b(\d{1,2})\s*(?:jahr\w*|years?)/, // "3 jahre"
  /\b(?:mind\.?|mindestens|ab)\s*(\d{1,2})\b/, // "mindestens 3" ohne das Wort Jahre; \b, sonst trifft "ab" in "aufgab 3"
];

function extractYears(sentence: string): { years: number; text: string } | null {
  for (const pattern of YEAR_PATTERNS) {
    const m = pattern.exec(sentence);
    if (m) return { years: Number(m[1]), text: m[0] };
  }
  return null;
}

function splitSentences(text: string): string[] {
  // Aufzählungszeichen (" - ", " • ") trennen wie Satzenden. Wird aus einer <li>-Liste beim
  // HTML-Entfernen EINE Zeile, würde sonst ein "idealerweise" im letzten Punkt auch das
  // "mehrjährige Erfahrung" im ersten Punkt entschärfen. Der Bindestrich nur MIT Leerzeichen
  // drumherum, sonst würde "3-5 Jahre" zerrissen.
  return text
    .toLowerCase()
    .split(/[.!?;\n]+|\s[-–•·]\s/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function checkRequirement(text: string, rules: FilterRules): FilterResult {
  for (const sentence of splitSentences(text)) {
    // Entschärfer gilt für den ganzen Satz und kommt zuerst. Das ist bewusst grob: lieber einen
    // Treffer verpassen als fälschlich aussortieren (ein Mensch oder eine zweite Stufe schaut noch drauf).
    if (rules.softeners.some((s) => sentence.includes(s))) continue;

    const phrase = rules.hardPhrases.find((p) => sentence.includes(p));
    if (phrase) return { disqualified: true, matched: phrase };

    if (rules.contextWords.some((w) => sentence.includes(w))) {
      const found = extractYears(sentence);
      if (found && found.years >= rules.minYears) return { disqualified: true, matched: found.text };
    }
  }
  return { disqualified: false };
}

// --- Demo ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const rules = JSON.parse(RULES_JSON) as FilterRules;
const hit = (text: string) => checkRequirement(text, rules);

check(hit('Du bringst mindestens 3 Jahre Berufserfahrung mit.').matched === '3 jahre', 'Zahl + Kontextwort');
check(!hit('Wir sind seit 20 Jahren am Markt. Erfahrung mit Java hilft.').disqualified, 'Zahl und Kontextwort in verschiedenen Sätzen');
check(!hit('Idealerweise 5 Jahre Erfahrung.').disqualified, 'Entschärfer im selben Satz');
check(!hit('Keine Berufserfahrung nötig, 3 Jahre Erfahrung sind kein Muss.').disqualified, 'Verneinung');
check(hit('2-4 Jahre Erfahrung').disqualified === false, 'Bereich: die untere Zahl (2) zählt, nicht die 4');
check(hit('3-5 Jahre Erfahrung').matched === '3-5 jahre', 'Bereich wird als Ganzes gemeldet');
check(hit('Erfahrung: 5+ years').matched === '5+ years', 'Plus-Schreibweise');
check(hit('Mehrjährige Praxis im Vertrieb').matched === 'mehrjährige', 'harte Phrase ohne Zahl');
check(!hit('Erfahrung im Team ab 2020 aufgebaut').disqualified, 'Jahreszahl ist keine Dauer');
// Liste, die beim HTML-Entfernen zu einer Zeile wurde: der Entschärfer im zweiten Punkt
// darf den ersten nicht retten.
check(hit('Langjährige Erfahrung in Java - idealerweise Kenntnisse in Kotlin').disqualified, 'Aufzählungszeichen trennt');
console.log('ok');
