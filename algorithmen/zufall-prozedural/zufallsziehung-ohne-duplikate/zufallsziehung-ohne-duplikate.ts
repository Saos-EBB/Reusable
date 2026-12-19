/*
 * Zufallszahlen ohne Wiederholung ziehen
 *
 * Wozu:      Lottozahlen, Bingo-Karten, "zwei verschiedene Angriffe": Zufallswerte aus einem Bereich,
 *            von denen keiner doppelt vorkommen darf.
 * Ablauf:    Variante A, neu ziehen bis es passt (drawUnique):
 *            1. Zahl im Bereich würfeln.
 *            2. Steht sie schon in der Merkliste (Set), verwerfen und noch einmal würfeln.
 *            3. Sonst übernehmen und merken, bis genug Zahlen beisammen sind.
 *            Variante B, mischen (drawByShuffle): den Bereich teilweise mischen (Fisher-Yates), die
 *            ersten n nehmen.
 *            Darauf aufgebaut: Bingo-Karte (je Spalte ein eigener Zahlenbereich, Mitte frei) und
 *            "irgendein Index außer diesem" (indexExcept, ganz ohne Wiederholen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (createNumbers),
 *            first-steps-in-java/src/Bingo.java (createCard, verifyCard); eigenes Projekt (privat): src/Logik/GameEngine.java
 *            (rollIdxExcept); dort Java
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node zufallsziehung-ohne-duplikate.ts
 * Geprüft:   ja, am 2026-11-15 mit node zufallsziehung-ohne-duplikate.ts und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Math.random() hat keinen Seed. Die Funktionen nehmen den Zufall deshalb als Parameter `rand`
 *   (Zahl in [0, 1)): der Test gibt eine feste Folge hinein, der Betrieb lässt den Standard stehen.
 * - Mehr Zahlen verlangen als der Bereich hergibt, endet in einer Endlosschleife. Vorher prüfen.
 * - Die Merkliste als Array macht jede Prüfung O(n) (includes läuft das Feld ab). Ein Set ist O(1).
 * - Variante A wird langsam, wenn fast der ganze Bereich gezogen wird (die letzten Zahlen trifft man
 *   kaum noch). Dann Variante B nehmen.
 * - array.sort(() => Math.random() - 0.5) ist KEIN faires Mischen. Fisher-Yates wie unten nehmen.
 */

type Rand = () => number;

function assertPossible(count: number, span: number): void {
  if (!Number.isInteger(count) || count < 0 || count > span) {
    throw new RangeError(`${count} verschiedene Zahlen aus ${span} gibt es nicht`);
  }
}

/** Variante A: count verschiedene Zahlen aus min … max (beide inklusive), in der Reihenfolge der Ziehung. */
function drawUnique(count: number, min: number, max: number, rand: Rand = Math.random): number[] {
  const span = max - min + 1;
  assertPossible(count, span);
  const seen = new Set<number>(); // ein Set behält die Einfügereihenfolge, es ist Merkliste und Ergebnis zugleich
  while (seen.size < count) {
    seen.add(min + Math.floor(rand() * span)); // schon vorhandene Zahlen ändern das Set nicht: also neu würfeln
  }
  return [...seen];
}

/** Variante B: nur die ersten count Plätze fertig mischen. Kein Wiederholen, dafür Speicher für den ganzen Bereich. */
function drawByShuffle(count: number, min: number, max: number, rand: Rand = Math.random): number[] {
  const span = max - min + 1;
  assertPossible(count, span);
  const all = Array.from({ length: span }, (_, i) => min + i);
  for (let i = 0; i < count; i++) {
    // Platz i tauscht mit einem zufälligen Platz von i bis zum Ende (i selbst eingeschlossen, sonst unfair).
    const j = i + Math.floor(rand() * (span - i));
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  return all.slice(0, count);
}

/**
 * Bingo-Karte 5 x 5, card[spalte][zeile]. Spalte B hat 1-15, I 16-30, N 31-45, G 46-60, O 61-75, die
 * Mitte ist das Freifeld 0. Weil sich die Bereiche der Spalten nicht überschneiden, genügt es, je Spalte
 * ohne Wiederholung zu ziehen.
 */
function bingoCard(rand: Rand = Math.random): number[][] {
  const card = Array.from({ length: 5 }, (_, col) => drawUnique(5, col * 15 + 1, col * 15 + 15, rand));
  card[2]![2] = 0;
  return card;
}

/**
 * Irgendein Index aus 0 … size-1 außer forbidden. Naheliegend wäre "würfeln, bis etwas anderes kommt";
 * das hängt aber für immer, wenn es nur einen Index gibt. Ohne Schleife: aus size-1 Möglichkeiten
 * ziehen und alles ab der verbotenen Stelle um eins nach oben schieben.
 */
function indexExcept(forbidden: number, size: number, rand: Rand = Math.random): number {
  if (size < 2) throw new RangeError('neben dem verbotenen Index gibt es keinen anderen');
  const index = Math.floor(rand() * (size - 1));
  return index >= forbidden ? index + 1 : index;
}

// --- Demo ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// Zufall mit Seed für die Demo (mulberry32, siehe Eintrag seed-rng-mulberry32).
function seeded(seed: number): Rand {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const inRange = (numbers: number[], min: number, max: number): boolean => numbers.every((n) => n >= min && n <= max);

// 6 aus 45. Sortiert wird erst hier: das ist Sache der Anzeige, nicht der Ziehung.
// Ohne Vergleichsfunktion sortiert JavaScript Zahlen als TEXT (10 vor 9).
const lotto = drawUnique(6, 1, 45, seeded(0)).sort((a, b) => a - b);
console.log(`6 aus 45 (Seed 0): ${lotto.join(' ')}`);
check(lotto.length === 6 && new Set(lotto).size === 6 && inRange(lotto, 1, 45), 'sechs verschiedene Zahlen im Bereich');
check(drawUnique(6, 1, 45, seeded(0)).sort((a, b) => a - b).join() === lotto.join(), 'gleicher Seed, gleiche Ziehung');

// Eine vorgegebene Folge zeigt das Verwerfen: 0.0 → 1, 0.0 → wieder 1 (verworfen), 0.5 → 3, 0.99 → 5.
const scripted = [0.0, 0.0, 0.5, 0.99];
check(drawUnique(3, 1, 5, () => scripted.shift()!).join() === '1,3,5', 'doppelte Zahl wird verworfen und neu gezogen');

// Ganzer Bereich: beide Varianten liefern jede Zahl genau einmal.
check(new Set(drawUnique(45, 1, 45, seeded(1))).size === 45, 'Variante A schafft den ganzen Bereich');
const shuffled = drawByShuffle(6, 1, 45, seeded(2));
check(shuffled.length === 6 && new Set(shuffled).size === 6 && inRange(shuffled, 1, 45), 'Variante B zieht ohne Wiederholung');
check(new Set(drawByShuffle(45, 1, 45, seeded(2))).size === 45, 'Variante B schafft den ganzen Bereich');

let threw = false;
try { drawUnique(46, 1, 45); } catch (e) { threw = e instanceof RangeError; }
check(threw, 'zu viele Zahlen verlangt: Fehler statt Endlosschleife');

const card = bingoCard(seeded(3));
console.log(`Bingo-Spalte B: ${card[0]!.join(' ')}, Spalte N: ${card[2]!.join(' ')}`);
const onCard = new Set<number>();
card.forEach((column, col) => column.forEach((n, row) => {
  if (col === 2 && row === 2) { check(n === 0, 'Mitte ist das Freifeld'); return; }
  check(n >= col * 15 + 1 && n <= col * 15 + 15, 'Zahl liegt im Bereich ihrer Spalte');
  onCard.add(n);
}));
check(onCard.size === 24, '24 verschiedene Zahlen und ein Freifeld');

const rng = seeded(4);
const hit = new Set(Array.from({ length: 1000 }, () => indexExcept(2, 5, rng)));
check([...hit].sort().join() === '0,1,3,4', 'jeder Index außer dem verbotenen kommt vor');
check(indexExcept(0, 2, rng) === 1 && indexExcept(1, 2, rng) === 0, 'bei zwei Möglichkeiten bleibt genau eine');
console.log('ok');
