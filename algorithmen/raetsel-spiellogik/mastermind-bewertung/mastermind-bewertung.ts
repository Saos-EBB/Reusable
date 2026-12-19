/*
 * MasterMind: schwarze und weiße Stifte korrekt zählen
 *
 * Wozu:      Einen Tipp gegen den Geheimcode bewerten: schwarz = richtige Zahl an richtiger Stelle,
 *            weiß = richtige Zahl an falscher Stelle. Knifflig sind doppelte Zahlen: jede Stelle
 *            des Codes darf nur einen Stift auslösen. Naives Zählen ("kommt die Zahl irgendwo im
 *            Code vor?") vergibt zu viele weiße Stifte.
 * Ablauf:    1. Auf Kopien von Tipp und Code arbeiten.
 *            2. Durchgang 1: alle exakten Treffer zählen und in beiden Kopien als verbraucht markieren.
 *            3. Durchgang 2: für jede übrige Tipp-Stelle die erste noch freie Code-Stelle mit
 *               derselben Zahl suchen, weiß zählen, Code-Stelle markieren, Suche abbrechen.
 * Herkunft:  eigenes Projekt (privat): MasterMind/MasterMind.java (evaluate), Beschreibung MasterMind/README_MasterMind.md, dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node mastermind-bewertung.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node mastermind-bewertung.ts
 */

interface Pins {
  black: number;
  white: number;
}

function evaluate(guess: readonly number[], secret: readonly number[]): Pins {
  if (guess.length !== secret.length) throw new Error("Tipp und Code müssen gleich lang sein");
  // Kopien, weil unten markiert wird. Arrays werden als Referenz übergeben; ohne Kopie wäre nach
  // dem ersten Aufruf der Geheimcode des Aufrufers zerstört. (readonly im Typ verhindert das
  // Versehen schon beim Kompilieren.)
  // "Verbraucht" wird als null markiert. Das Original nimmt zwei verschiedene Zahlen außerhalb
  // von 1-6 (0 im Tipp, 7 im Code), damit Markierung nie auf Markierung passt. Mit null gilt
  // dasselbe, solange die Tipp-Stelle vor dem Vergleich auf null geprüft wird.
  const g: (number | null)[] = [...guess];
  const s: (number | null)[] = [...secret];
  let black = 0;
  let white = 0;

  // Durchgang 1 muss vollständig durchlaufen, bevor weiß gezählt wird. Sonst könnte eine
  // Tipp-Stelle eine Code-Stelle als "weiß" verbrauchen, die weiter hinten ein exakter Treffer
  // gewesen wäre.
  for (let i = 0; i < g.length; i++) {
    if (g[i] === s[i]) {
      black++;
      g[i] = null;
      s[i] = null;
    }
  }

  for (const value of g) {
    if (value === null) continue;
    const j = s.indexOf(value); // erste noch freie Code-Stelle mit dieser Zahl
    if (j !== -1) {
      white++;
      s[j] = null; // eine Code-Stelle löst höchstens einen Stift aus
    }
  }
  return { black, white };
}

/** Eingabe wie "1234" prüfen und in Zahlen umwandeln; null bei ungültiger Eingabe. */
function parseCode(input: string): number[] | null {
  // ^ und $ nicht vergessen, sonst ginge auch "x1234y" durch.
  return /^[1-6]{4}$/.test(input) ? [...input].map(Number) : null;
}

// ---- Demo ----
function check(guess: string, secret: string, black: number, white: number): void {
  const pins = evaluate(parseCode(guess)!, parseCode(secret)!);
  if (pins.black !== black || pins.white !== white) {
    throw new Error(`${guess} gegen ${secret}: ${JSON.stringify(pins)}`);
  }
}

check("1234", "1234", 4, 0);
check("4321", "1234", 0, 4);
check("5555", "1234", 0, 0);
// Die Doppel-Falle: der Code enthält nur EINE 1, also nur ein Stift (der schwarze).
check("1111", "1234", 1, 0);
// Tipp 1 2 1 1 gegen 1 1 2 2: Stelle 1 schwarz; die 2 und eine der übrigen Einsen weiß.
check("1211", "1122", 1, 2);
check("1166", "6611", 0, 4);
// Die erste 2 darf die 2 im Code nicht als weiß verbrauchen: sie gehört dem exakten Treffer dahinter.
check("2255", "1234", 1, 0);

const secret = [1, 1, 2, 2];
evaluate([1, 2, 1, 1], secret);
if (secret.join("") !== "1122") throw new Error("Code wurde verändert");
if (parseCode("1237") !== null || parseCode("123") !== null) throw new Error("Eingabeprüfung");
console.log("ok");
