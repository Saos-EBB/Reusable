/*
 * Rechner in umgekehrter polnischer Notation (RPN)
 *
 * Wozu:      Ausdrücke wie "3 4 + 2 *" ohne Klammern und ohne Vorrangregeln auswerten. Das ist die
 *            einfachste Form eines Interpreters und zeigt, wie ein Stack als Zwischenspeicher dient.
 * Ablauf:    1. Eingabe an Leerzeichen in Token zerlegen.
 *            2. Token ist eine Zahl -> auf den Stack.
 *            3. Token ist ein Befehl -> prüfen, ob genug Werte auf dem Stack liegen (Stelligkeit).
 *            4. Operanden nur ANSEHEN, Ergebnis berechnen; bei einem Fehler bleibt der Stack unverändert.
 *            5. Erst bei Erfolg die Operanden entfernen und das Ergebnis ablegen.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/TaschenRechnerV42Adv.java (Beschreibung: RPNRechner/README.md), dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node rpn-rechner-mit-stack.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node rpn-rechner-mit-stack.ts
 */

/** Fachlicher Fehler (Division durch 0 usw.). Der Stack ist danach unverändert. */
class RpnError extends Error {}

function fail(message: string): never {
  throw new RpnError(message);
}

/**
 * Ein Befehl: wie viele Werte er vom Stack braucht und was er dafür zurücklegt.
 * Die Operanden kommen in Eingabereihenfolge an: der letzte lag oben auf dem Stack.
 * "5 3 -" ruft also apply(5, 3) auf und ergibt 2. Genau hier passiert der klassische Fehler:
 * wer zweimal pop() aufruft, bekommt zuerst die 3 und rechnet leicht 3 - 5.
 */
interface Command {
  arity: number;
  apply: (...args: number[]) => number[];
}

// Bei arity 2 sind a und b sicher vorhanden; das "!" sagt das dem Compiler.
const binary = (f: (a: number, b: number) => number[]): Command => ({ arity: 2, apply: (a, b) => f(a!, b!) });
const unary = (f: (x: number) => number[]): Command => ({ arity: 1, apply: (x) => f(x!) });

function factorial(x: number): number {
  // Über 170! läuft number über (Infinity).
  if (!Number.isInteger(x) || x < 0 || x > 170) fail("Fakultät braucht eine ganze Zahl von 0 bis 170");
  let result = 1;
  for (let i = 2; i <= x; i++) result *= i;
  return result;
}

// Map statt Objekt: bei einem Objekt wären auch "constructor" oder "toString" gültige "Befehle".
const COMMANDS = new Map<string, Command>([
  ["+", binary((a, b) => [a + b])],
  ["-", binary((a, b) => [a - b])],
  ["*", binary((a, b) => [a * b])],
  // Ohne die Prüfung käme keine Ausnahme, sondern Infinity oder NaN heraus.
  ["/", binary((a, b) => (b === 0 ? fail("Division durch 0") : [a / b]))],
  ["yx", binary((y, x) => [y ** x])],
  ["sqrt", unary((x) => (x < 0 ? fail("Wurzel aus negativer Zahl") : [Math.sqrt(x)]))],
  ["inv", unary((x) => (x === 0 ? fail("Kehrwert von 0") : [1 / x]))],
  ["ln", unary((x) => (x <= 0 ? fail("ln braucht eine positive Zahl") : [Math.log(x)]))],
  ["fact", unary((x) => [factorial(x)])],
  // Stack-Befehle passen ins selbe Schema: sie legen nur andere Werte zurück.
  ["swap", binary((a, b) => [b, a])],
  ["dup", unary((x) => [x, x])],
  ["drop", unary(() => [])],
  ["pi", { arity: 0, apply: () => [Math.PI] }],
]);

// Number() nähme auch "" (ergibt 0), "0x10" und "Infinity" an; deshalb das Muster vorab prüfen.
// "-3" ist eine Zahl, ein einzelnes "-" nicht.
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

class RpnCalculator {
  /** Ende des Arrays = oberstes Element. */
  readonly stack: number[] = [];

  enter(token: string): void {
    if (NUMBER.test(token)) {
      const value = Number(token);
      // "1e999" passt auf das Muster, ergibt aber Infinity und würde damit weiterrechnen.
      if (!Number.isFinite(value)) fail(`Zahl außerhalb des Bereichs: ${token}`);
      this.stack.push(value);
      return;
    }
    if (token === "clear") {
      this.stack.length = 0;
      return;
    }
    const command = COMMANDS.get(token);
    if (!command) fail(`Unbekannter Befehl: ${token}`);
    // Stelligkeit VOR der Ausführung prüfen, sonst liefert pop() auf leerem Stack undefined
    // und die Rechnung ergibt still NaN.
    if (this.stack.length < command.arity) fail(`${token} braucht ${command.arity} Wert(e) auf dem Stack`);
    const start = this.stack.length - command.arity; // nicht slice(-arity): slice(-0) wäre der ganze Stack
    const results = command.apply(...this.stack.slice(start)); // wirft bei Fehler; Stack noch unberührt
    // NaN/Infinity (z. B. "-8 0.5 yx", Überlauf bei "*") nie auf den Stack legen: das Versprechen "Fehler lassen
    // den Stack unverändert" gilt auch dafür, und das Ergebnis würde alle weiteren Rechnungen anstecken.
    if (!results.every(Number.isFinite)) fail(`${token}: Ergebnis ist keine endliche Zahl`);
    this.stack.splice(start, command.arity, ...results); // Operanden durch Ergebnis ersetzen
  }

  enterLine(line: string): void {
    for (const token of line.split(/\s+/).filter(Boolean)) this.enter(token);
  }

  /** Die obersten vier Ebenen; Ebene 1 (oben auf dem Stack) steht unten wie beim Taschenrechner. */
  display(): string {
    const lines: string[] = [];
    for (let level = 4; level >= 1; level--) {
      const value = this.stack[this.stack.length - level];
      lines.push(`${level}:${value === undefined ? "" : value.toFixed(6).padStart(22)}`);
    }
    return lines.join("\n");
  }
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
function fails(calculator: RpnCalculator, token: string): boolean {
  try {
    calculator.enter(token);
    return false;
  } catch (error) {
    if (error instanceof RpnError) return true;
    throw error;
  }
}

const c = new RpnCalculator();
const stackIs = (...expected: number[]) => c.stack.join() === expected.join();

c.enterLine("3 4 + 2 *"); // (3 + 4) * 2
check(stackIs(14), "(3+4)*2 = 14");
c.enterLine("clear 5 3 -"); // Reihenfolge: 5 - 3, nicht 3 - 5
check(stackIs(2), "5 3 - = 2");
c.enterLine("clear 2 10 yx");
check(stackIs(1024), "2 hoch 10");
c.enterLine("clear 8 -2 /"); // "-2" ist eine Zahl, kein Minus
check(stackIs(-4), "negative Zahl");
c.enterLine("clear 1 2 swap dup");
check(stackIs(2, 1, 1), "swap und dup");
c.enterLine("clear 5 fact 16 sqrt");
check(stackIs(120, 4), "fact und sqrt");
c.enterLine("clear 9 pi drop");
check(stackIs(9), "pi und drop");

// Fehler lassen den Stack unverändert.
c.enterLine("clear 7 0");
check(fails(c, "/") && stackIs(7, 0), "Division durch 0");
c.enterLine("clear -4");
check(fails(c, "sqrt") && fails(c, "ln") && fails(c, "fact"), "ungültige Operanden");
check(fails(c, "+") && stackIs(-4), "zu wenige Werte");
check(fails(c, "foo") && fails(c, "Infinity") && fails(c, "constructor"), "unbekannte Token");

// NaN/Infinity kommen nicht auf den Stack, der Stack bleibt unverändert.
c.enterLine("clear -8 0.5");
check(fails(c, "yx") && stackIs(-8, 0.5), "negative Basis mit gebrochenem Exponenten");
c.enterLine("clear 1e308 10");
check(fails(c, "*") && stackIs(1e308, 10), "Überlauf");
check(fails(c, "1e999") && stackIs(1e308, 10), "Zahl außerhalb des Bereichs");

c.enterLine("clear 1 2 3 4 5");
console.log(c.display()); // zeigt 2 bis 5, die 1 liegt tiefer
check(c.display().split("\n").length === 4 && c.display().startsWith("4:"), "vier Ebenen");
console.log("ok");
