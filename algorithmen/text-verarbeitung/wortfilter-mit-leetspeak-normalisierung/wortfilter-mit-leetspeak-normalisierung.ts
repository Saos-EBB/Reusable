/*
 * Wortfilter mit Leetspeak- und Sperrschrift-Normalisierung
 *
 * Wozu:      Eine Wortliste (unerwünschte Wörter in Chat, Profiltext, Nickname) lässt sich mit "m1st",
 *            "m!st" oder "m i s t" trivial umgehen. Vor dem Abgleich wird der Text deshalb normalisiert.
 *            Gedacht zum MARKIEREN für die Moderation, nicht zum harten Blockieren: die Normalisierung
 *            erzeugt auch Fehlalarme.
 * Ablauf:    1. Wortliste beim Start aufbauen: feste Liste plus eigene Wörter aus der Datenbank
 *               (Ladefehler abfangen, der Dienst startet trotzdem).
 *            2. Leetspeak zurückübersetzen: 0->o, 1->i, 3->e, 4->a, 5->s, @->a, $->s ...
 *            3. Sperrschrift zusammenziehen: ab drei Einzelzeichen, getrennt durch Leerzeichen/Punkt/Strich.
 *            4. Text in Wörter zerlegen und GANZE Wörter gegen die Liste prüfen.
 *            5. Original UND Normalform prüfen; das erste gefundene Wort zurückgeben (für Flag/Ticket).
 * Herkunft:  XXX: src/modules/core/moderation/profanity.service.ts, profanity.wordlist.ts;
 *            YourBrand: backend/src/modules/core/moderation/profanity.service.ts
 *            (dort mit dem Paket leo-profanity; hier ist der Ganzwort-Abgleich selbst gebaut)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node wortfilter-mit-leetspeak-normalisierung.ts
 * Geprüft:   ja, am 2026-11-15 mit node wortfilter-mit-leetspeak-normalisierung.ts und tsc --noEmit --strict
 */

const LEET: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '6': 'b', '7': 't', '8': 'b', '9': 'g',
  '@': 'a', '$': 's', '!': 'i',
};
// Das "!" nur übersetzen, wenn direkt danach ein Buchstabe oder eine Ziffer kommt ("m!st").
// Das Original übersetzte jedes "!", dadurch wurde aus "m1st!" am Satzende "misti" und rutschte durch.
const LEET_RE = /[013456789@$]|!(?=[\p{L}\p{N}])/gu;

// Sperrschrift: ein einzelnes Zeichen, dann mindestens ZWEI weitere, jeweils durch Trenner abgesetzt.
// - (?<!\S) und (?!\S): davor und danach muss Leerraum oder Textrand sein, sonst würde mitten in
//   normalen Wörtern angesetzt ("das i s t" darf nicht bei "s" von "das" beginnen).
// - {2,}: erst ab drei Zeichen. Mit {1,} würden zwei normale Einbuchstaben-Wörter verklebt.
const SPACED_RE = /(?<!\S)\S(?:[.\-_* ]+\S){2,}(?!\S)/g;

function normalize(text: string): string {
  const unleeted = text.replace(LEET_RE, (c) => LEET[c] ?? c);
  return unleeted.replace(SPACED_RE, (run) => run.replace(/[.\-_* ]+/g, ''));
}

class WordFilter {
  private readonly words = new Set<string>();

  constructor(staticWords: readonly string[]) {
    this.add(staticWords);
  }

  add(words: readonly string[]): void {
    for (const w of words) this.words.add(w.toLowerCase().trim());
  }

  // Eigene Wörter aus der Datenbank nachladen. Der try/catch ist Absicht: fehlt die Tabelle noch
  // (Migration nicht gelaufen), soll der Dienst mit der festen Liste starten statt gar nicht.
  // Anders als im Original wird der Fehler aber gemeldet und nicht still verschluckt.
  async loadCustomWords(load: () => Promise<string[]>, warn: (msg: string) => void = console.warn): Promise<void> {
    try {
      this.add(await load());
    } catch (error) {
      warn(`Eigene Wörter nicht geladen, weiter mit fester Liste: ${String(error)}`);
    }
  }

  // Ganze Wörter vergleichen, keine Teilstrings: sonst schlägt "mist" in "Optimist" an.
  private findInWords(text: string): string | null {
    for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if (this.words.has(token)) return token;
    }
    return null;
  }

  // BEIDE Fassungen prüfen: die Normalform fängt Verschleierung, das Original fängt Listeneinträge,
  // die selbst Ziffern enthalten ("d00f"), und Fälle, die die Normalisierung kaputt machen würde.
  find(text: string): string | null {
    return this.findInWords(text) ?? this.findInWords(normalize(text));
  }
}

// --- Demo (mit harmlosen Platzhalter-Wörtern) ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

async function main(): Promise<void> {
  const filter = new WordFilter(['mist', 'doof', 'bl0ed']);

  check(normalize('ich b i n da') === 'ich bin da', 'Sperrschrift zusammenziehen');
  check(normalize('a b') === 'a b', 'zwei Einzelzeichen bleiben getrennt');
  check(normalize('m.1.s-t') === 'mist', 'Trenner und Leetspeak zusammen');

  check(filter.find('So ein Mist') === 'mist', 'Klartext, Großschreibung egal');
  check(filter.find('so ein m1st') === 'mist', 'Ziffer');
  check(filter.find('so ein m!st') === 'mist', 'Ausrufezeichen im Wort');
  check(filter.find('M1st!') === 'mist', 'Ausrufezeichen am Ende bleibt Satzzeichen');
  check(filter.find('du bist d 0 0 f') === 'doof', 'gesperrt und verschleiert');
  check(filter.find('total bl0ed') === 'bl0ed', 'Listeneintrag mit Ziffer trifft nur im Original');
  check(filter.find('Ich bin Optimist') === null, 'kein Treffer im Wortinneren');
  check(filter.find('Treffen um 15 Uhr!') === null, 'normale Zahlen und Satzzeichen stören nicht');

  const warnings: string[] = [];
  await filter.loadCustomWords(async () => { throw new Error('relation "custom_words" does not exist'); }, (m) => warnings.push(m));
  check(warnings.length === 1 && filter.find('mist') === 'mist', 'Ladefehler wird gemeldet, Filter läuft weiter');

  await filter.loadCustomWords(async () => ['Quatsch ']);
  check(filter.find('so ein qu4t5ch') === 'quatsch', 'eigenes Wort aus der Datenbank');
}

main().then(() => console.log('ok'));
