/*
 * Suchraum einschränken über Abstands-Rückmeldung (Zahlenraten)
 *
 * Wozu:      Gesucht ist eine geheime Zahl von 0 bis 100. Auf einen Tipp gibt es nur die Auskunft,
 *            wie weit er daneben liegt (1-3, 4-10, 11-20 oder mehr als 20), nicht in welche
 *            Richtung. Trotzdem lässt sich daraus ableiten, welche Zahlen noch möglich sind.
 *            Dasselbe Prinzip steckt in jedem Löser, der mit unscharfen Hinweisen arbeitet:
 *            Kandidatenliste führen und nach jedem Hinweis alles streichen, was nicht dazu passt.
 * Ablauf:    1. Alle Zahlen sind Kandidaten.
 *            2. Tipp wählen: der erste Kandidat ab der Mitte zwischen kleinstem und größtem.
 *            3. Rückmeldung in einen Abstandsbereich [min, max] übersetzen.
 *            4. Streichen: was näher als min am Tipp liegt (innerer Ring) und was weiter als max
 *               entfernt ist (alles außerhalb des äußeren Rings).
 *            5. Wiederholen, bis der Abstand 0 ist.
 * Herkunft:  java-learning: first-steps-in-java/src/ZahlenRatenV2.java, dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node kandidaten-eliminierung-ratespiel.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node kandidaten-eliminierung-ratespiel.ts
 */

const MAX = 100;

/** Abstandsbereich, den eine Rückmeldung zulässt. "hit" = Abstand 0. */
type Feedback = "hit" | { min: number; max: number };

/** Die Auskunft des Spielleiters: nur die Abstandsklasse, keine Richtung. */
function feedback(guess: number, secret: number): Feedback {
  const gap = Math.abs(guess - secret);
  if (gap === 0) return "hit";
  if (gap <= 3) return { min: 1, max: 3 };
  if (gap <= 10) return { min: 4, max: 10 };
  if (gap <= 20) return { min: 11, max: 20 };
  return { min: 21, max: MAX };
}

const allCandidates = (): number[] => Array.from({ length: MAX + 1 }, (_, i) => i);

/**
 * Streicht in einem Durchgang beide Bereiche: zu nah am Tipp und zu weit weg. Übrig bleiben zwei
 * Streifen links und rechts vom Tipp. Der Tipp selbst fällt immer heraus (Abstand 0 < min).
 *
 * filter liefert ein neues Array. Das ist sicherer als splice() in einer Schleife über dasselbe
 * Array (dabei werden Elemente übersprungen), und die Bedingung statt Zahlenbereichen spart das
 * Begrenzen auf 0..100.
 */
function eliminate(candidates: number[], guess: number, band: { min: number; max: number }): number[] {
  return candidates.filter((c) => {
    const gap = Math.abs(c - guess);
    return gap >= band.min && gap <= band.max;
  });
}

/**
 * Die Mitte zwischen kleinstem und größtem Kandidaten halbiert den Suchraum am ehesten. Das Array
 * hat aber Lücken, die rechnerische Mitte ist oft gar kein Kandidat mehr. Deshalb den ersten
 * Kandidaten ab der Mitte nehmen (Array ist aufsteigend sortiert).
 */
function nextGuess(candidates: number[]): number {
  const first = candidates[0];
  const last = candidates.at(-1);
  // Kann bei ehrlichen Rückmeldungen nicht passieren, bei widersprüchlichen schon.
  if (first === undefined || last === undefined) throw new Error("keine Kandidaten mehr: Rückmeldungen widersprechen sich");
  // Math.floor: "/" liefert in JS eine Kommazahl, (40 + 61) / 2 wäre 50.5.
  const middle = Math.floor((first + last) / 2);
  return candidates.find((c) => c >= middle) ?? last;
}

/** Lässt den Computer allein raten und liefert die Zahl der Versuche. */
function solve(secret: number): number {
  let candidates = allCandidates();
  for (let round = 1; ; round++) {
    const guess = nextGuess(candidates);
    const result = feedback(guess, secret);
    if (result === "hit") return round;
    candidates = eliminate(candidates, guess, result);
  }
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}

// Tipp 50, Auskunft "4 bis 10 entfernt": es bleiben 40..46 und 54..60.
const left = eliminate(allCandidates(), 50, { min: 4, max: 10 });
check(left.join() === "40,41,42,43,44,45,46,54,55,56,57,58,59,60", "zwei Streifen");
// Die rechnerische Mitte (40 + 60) / 2 = 50 ist gestrichen; nächster Kandidat darüber ist 54.
check(nextGuess(left) === 54, "Mitte in der Lücke");

// Am Rand gibt es nur einen Streifen: Tipp 2, "11 bis 20 entfernt" -> 13..22.
const edge = eliminate(allCandidates(), 2, { min: 11, max: 20 });
check(edge[0] === 13 && edge.length === 10, "Rand");

const worst = Math.max(...allCandidates().map(solve));
console.log(`jede Zahl gefunden, höchstens ${worst} Versuche`);
check(worst <= 9, "Suchraum schrumpft schnell"); // statt bis zu 101 Versuchen beim Durchzählen
console.log("ok");
