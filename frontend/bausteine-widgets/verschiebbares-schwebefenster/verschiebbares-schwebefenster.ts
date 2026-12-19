/*
 * Schwebendes, verschiebbares Fenster (Taschenrechner) mit gemerkter Position und eigenem Ausdrucks-Parser
 *
 * Wozu:      Ein kleines Werkzeug soll über der ganzen Seite schweben, sich aus dem Weg ziehen lassen
 *            und beim nächsten Besuch dort liegen, wo man es hingelegt hat. Gerechnet wird mit einem
 *            eigenen Parser: `eval` würde beliebigen Code ausführen und kennt weder Komma noch Prozent.
 * Ablauf:    1. Position = Abstand von links und von unten, in localStorage gemerkt.
 *            2. pointerdown auf dem Griff: Startpunkt merken, Zeiger einfangen (setPointerCapture).
 *            3. pointermove: erst ab 4 px Weg gilt es als Ziehen; neue Position ins Fenster klemmen.
 *            4. pointerup: Position speichern. Wurde gezogen, wird der folgende Klick ignoriert.
 *            5. resize und Öffnen/Schließen: Position erneut klemmen (das Panel ist größer als der Knopf).
 *            6. evaluate(): Text → Token → rekursiver Abstieg (Summe → Produkt → Faktor) → Zahl oder null.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/admin/PocketCalculator.tsx, frontend/lib/calc.ts
 * Braucht:   nichts. Geprüft mit Node 22 und TypeScript 6. Gehört zu verschiebbares-schwebefenster.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 verschiebbares-schwebefenster.ts
 *            (erzeugt die .js neben der HTML-Datei), dann `python3 -m http.server` und
 *            http://localhost:8000/verschiebbares-schwebefenster.html öffnen.
 *            Nur Parser und Klemmen: node verschiebbares-schwebefenster.ts
 * Geprüft:   ja, am 2026-11-15 mit `node verschiebbares-schwebefenster.ts`, `tsc --noEmit --strict` und,
 *            übersetzt, mit Playwright 1.63 (headless Chromium): Ziehen verschiebt und öffnet nicht,
 *            Klick öffnet, Position übersteht Neuladen, Verkleinern holt das Panel ins Fenster zurück,
 *            Tasten und Tastatur rechnen, Esc schließt.
 */

// ---------- Rechnen ohne eval ----------

type Token = { type: 'num'; value: number } | { type: 'op'; value: string };

function tokenize(source: string): Token[] | null {
  // Schöne Zeichen der Tasten (× ÷ −) auf die üblichen abbilden.
  const text = source.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    // Leerzeichen ZWISCHEN Token überspringen, nicht vorab alle löschen (so das Original):
    // sonst wird aus "2 3" stillschweigend 23.
    if (/\s/.test(text[i]!)) {
      i += 1;
      continue;
    }
    // Komma oder Punkt als Dezimaltrenner; "5," (noch beim Tippen) und ",5" sind erlaubt.
    const number = /^\d+(?:[.,]\d*)?|^[.,]\d+/.exec(text.slice(i));
    if (number) {
      tokens.push({ type: 'num', value: Number(number[0].replace(',', '.')) });
      i += number[0].length;
    } else if ('+-*/()%'.includes(text[i]!)) {
      tokens.push({ type: 'op', value: text[i]! });
      i += 1;
    } else {
      return null; // unbekanntes Zeichen: gar nicht erst rechnen
    }
  }
  return tokens;
}

/**
 * Rechnet + − × ÷ mit Klammern und Punkt vor Strich.
 * Prozent wie am Tischrechner: "200 + 19 %" = 238 (19 % VON 200 dazu), sonst "50 %" = 0,5.
 * Unvollständige oder kaputte Eingabe ergibt null statt eines Fehlers: während des Tippens ist
 * der Ausdruck fast immer unvollständig ("2 +"), die Anzeige bleibt dann einfach leer.
 */
export function evaluate(source: string): number | null {
  const tokens = tokenize(source);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  const isOp = (value: string): boolean => {
    const token = tokens[pos];
    return token?.type === 'op' && token.value === value;
  };

  // Summe = Produkt (('+'|'-') Produkt ['%'])*
  function sum(): number {
    let left = product(false);
    while (isOp('+') || isOp('-')) {
      const op = tokens![pos++]!.value;
      let right = product(true);
      if (isOp('%')) {
        pos += 1;
        right = (left * right) / 100; // b Prozent von a
      }
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  // Produkt = Faktor (('*'|'/') Faktor)*
  // rightOfSum: Steht der Ausdruck rechts von + oder −, gehört ein abschließendes % der Summe.
  function product(rightOfSum: boolean): number {
    let left = factor(rightOfSum);
    while (isOp('*') || isOp('/')) {
      const op = tokens![pos++]!.value;
      const right = factor(false);
      if (op === '/' && right === 0) throw new Error('Division durch 0');
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  // Faktor = '-' Faktor | '(' Summe ')' | Zahl, danach optional '%' (= durch 100)
  function factor(rightOfSum: boolean): number {
    if (isOp('-')) {
      pos += 1;
      return -factor(rightOfSum);
    }
    if (isOp('+')) {
      pos += 1;
      return factor(rightOfSum);
    }
    let value: number;
    if (isOp('(')) {
      pos += 1;
      value = sum();
      if (!isOp(')')) throw new Error('Klammer fehlt');
      pos += 1;
    } else {
      const token = tokens![pos++];
      if (!token || token.type !== 'num') throw new Error('Zahl erwartet');
      value = token.value;
    }
    if (isOp('%')) {
      const next = tokens![pos + 1];
      const endsSummand = !next || (next.type === 'op' && '+-)'.includes(next.value));
      // "200 + 19 %": das % stehen lassen, sum() verrechnet es mit dem linken Wert.
      if (!(rightOfSum && endsSummand)) {
        pos += 1;
        value /= 100;
      }
    }
    return value;
  }

  try {
    const result = sum();
    // pos !== Länge: es blieb etwas übrig, z. B. "2 3" oder ")".
    if (pos !== tokens.length || !Number.isFinite(result)) return null;
    // Gleitkomma-Rauschen entfernen: 0,1 + 0,2 soll 0,3 sein, nicht 0,30000000000000004.
    return Math.round(result * 1e10) / 1e10;
  } catch {
    return null;
  }
}

export function formatResult(n: number): string {
  // Ohne Tausenderpunkte: das Ergebnis wandert zurück ins Eingabefeld und "1.234" würde beim
  // Weiterrechnen als 1,234 gelesen.
  return n.toLocaleString('de-DE', { maximumFractionDigits: 10, useGrouping: false });
}

// ---------- Position ----------

// Abstand links/UNTEN statt links/oben: Knopf und Panel teilen dieselbe untere linke Ecke. Das Panel
// wächst beim Öffnen nach oben, ohne dass man die Position umrechnen muss.
export interface Position {
  left: number;
  bottom: number;
}

interface Size {
  width: number;
  height: number;
}

/** Hält ein Element der Größe `box` vollständig im Fenster `viewport`. */
export function clampPosition(pos: Position, box: Size, viewport: Size): Position {
  return {
    // Math.max(0, …) außen herum: ist das Element größer als das Fenster, lieber links/unten bündig.
    left: Math.round(Math.min(Math.max(0, pos.left), Math.max(0, viewport.width - box.width))),
    bottom: Math.round(Math.min(Math.max(0, pos.bottom), Math.max(0, viewport.height - box.height))),
  };
}

const DEFAULT_POSITION: Position = { left: 16, bottom: 16 };
const STORAGE_KEY = 'floating-calc-position';
const DRAG_THRESHOLD = 4; // px; darunter ist es ein (leicht verwackelter) Klick

function loadPosition(): Position {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Position | null;
    // Gespeichertes kann von einer alten Version stammen oder von Hand verändert sein: prüfen.
    return saved && Number.isFinite(saved.left) && Number.isFinite(saved.bottom) ? saved : DEFAULT_POSITION;
  } catch {
    return DEFAULT_POSITION; // localStorage gesperrt oder Inhalt kein JSON
  }
}

// ---------- Verdrahtung ----------

function mountFloatingCalculator(root: HTMLElement): void {
  const $ = <T extends HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
  const fab = $<HTMLButtonElement>('.calc-fab');
  const panel = $('.calc-panel');
  const input = $<HTMLInputElement>('.calc-input');
  const output = $('.calc-result');
  let position = loadPosition();
  let dragged = false;

  // Handy/Tablet: die Bildschirmtastatur würde den Rechner verdecken. inputmode="none" lässt das
  // Feld fokussierbar, blendet aber keine Tastatur ein; getippt wird auf den eigenen Tasten.
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch) input.inputMode = 'none';

  function place(next: Position): void {
    position = clampPosition(next, { width: root.offsetWidth, height: root.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    root.style.left = `${position.left}px`;
    root.style.bottom = `${position.bottom}px`;
  }

  function makeDraggable(handle: HTMLElement): void {
    handle.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return; // nur linke Taste bzw. Finger
      const start = { x: down.clientX, y: down.clientY, ...position };
      dragged = false;
      // Einfangen: alle weiteren Zeiger-Ereignisse gehen an den Griff, auch wenn der Zeiger ihn
      // verlässt oder das Fenster. Ohne das reißt das Ziehen bei schnellen Bewegungen ab.
      handle.setPointerCapture(down.pointerId);
      const move = (event: PointerEvent): void => {
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (!dragged && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        dragged = true;
        place({ left: start.left + dx, bottom: start.bottom - dy }); // y wächst nach unten, bottom nach oben
      };
      const up = (): void => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        if (dragged) {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(position));
          } catch {
            /* privater Modus: dann gilt die Position nur bis zum Neuladen */
          }
        }
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  function setOpen(open: boolean): void {
    panel.hidden = !open;
    fab.hidden = open;
    place(position); // das Panel ist größer als der Knopf: am Rand würde es sonst hinausragen
    if (open && !touch) input.focus();
    if (!open) fab.focus(); // Fokus nicht ins Leere fallen lassen
  }

  function showResult(): void {
    const value = evaluate(input.value);
    output.textContent = value === null ? '' : `= ${formatResult(value)}`;
  }

  function press(key: string): void {
    if (key === 'C') input.value = '';
    else if (key === '=') {
      const value = evaluate(input.value);
      if (value !== null) input.value = formatResult(value); // mit dem Ergebnis weiterrechnen
    } else input.value += key;
    showResult();
    if (!touch) input.focus();
  }

  makeDraggable(fab);
  makeDraggable($('.calc-grip'));

  // Nach pointerup feuert der Browser trotzdem ein click auf dem Knopf. Ohne diese Abfrage
  // würde jedes Verschieben den Rechner öffnen.
  fab.addEventListener('click', () => {
    if (!dragged) setOpen(true);
  });
  $('.calc-close').addEventListener('click', () => setOpen(false));
  // Die Tasten des Griffs (Schließen) sollen kein Ziehen starten.
  $('.calc-close').addEventListener('pointerdown', (event) => event.stopPropagation());

  $('.calc-keys').addEventListener('click', (event) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (key) press(key.dataset.key!);
  });
  input.addEventListener('input', showResult);
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      // Esc schließt nur den Rechner. Ohne stopPropagation ginge das Ereignis weiter zum Dokument
      // und würde dort auch den Dialog/das Menü dahinter schließen.
      event.stopPropagation();
      setOpen(false);
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      press('=');
    }
  });

  // Fenster kleiner gezogen, Handy gedreht, anderer Bildschirm: zurück ins Sichtbare holen.
  window.addEventListener('resize', () => place(position));
  place(position);
}

// ---------- Start: im Browser verdrahten, in Node rechnen ----------

if (typeof document !== 'undefined') {
  // Nur verdrahten, wenn die Seite das Markup hat. So lässt sich die Datei auch nur wegen
  // evaluate() importieren (siehe verschiebbares-schwebefenster.tsx).
  const root = document.querySelector<HTMLElement>('.calc');
  if (root) mountFloatingCalculator(root);
} else {
  const same = (actual: unknown, expected: unknown): void => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  };
  same(evaluate('2 + 3 × 4'), 14);
  same(evaluate('(2 + 3) × 4'), 20);
  same(evaluate('1,5 + 2.5'), 4);
  same(evaluate('0,1 + 0,2'), 0.3);
  same(evaluate('−3 × −2'), 6);
  same(evaluate('200 + 19 %'), 238);
  same(evaluate('200 − 10 %'), 180);
  same(evaluate('200 × 10 %'), 20);
  same(evaluate('50 %'), 0.5);
  same(evaluate('100 + 10 % × 2'), 100.2); // % mitten im Produkt = durch 100
  same(evaluate('2 +'), null);
  same(evaluate('(2 + 3'), null);
  same(evaluate('2 3'), null);
  same(evaluate('1 ÷ 0'), null);
  same(evaluate('alert(1)'), null);
  same(evaluate(''), null);
  same(formatResult(1234.5), '1234,5');

  const viewport = { width: 800, height: 600 };
  same(clampPosition({ left: 900, bottom: -20 }, { width: 100, height: 50 }, viewport), { left: 700, bottom: 0 });
  same(clampPosition({ left: 10, bottom: 580 }, { width: 100, height: 300 }, viewport), { left: 10, bottom: 300 });
  same(clampPosition({ left: 10, bottom: 10 }, { width: 900, height: 700 }, viewport), { left: 0, bottom: 0 });
  console.log('ok: Parser (Klammern, Komma, Prozent, kaputte Eingabe) und Klemmen');
}
