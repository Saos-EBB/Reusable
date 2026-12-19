/*
 * Schwebendes, verschiebbares Fenster in React: Ziehen als Hook, gemerkte Position
 *
 * Wozu:      Ein Werkzeug (hier ein Taschenrechner) schwebt über der Seite, lässt sich mit Maus oder
 *            Finger verschieben und liegt beim nächsten Besuch wieder dort.
 * Ablauf:    1. Zustand: `open`, `position` (Abstand links/unten). Start mit Standardwert; die
 *               gespeicherte Position wird erst in einem Effekt gelesen (auf dem Server gibt es
 *               kein localStorage, und Server- und Client-Markup müssen gleich sein).
 *            2. useDrag(): onPointerDown für die Ziehfläche. Zeiger einfangen, ab 4 px gilt es als
 *               Ziehen, Position ins Fenster klemmen, beim Loslassen speichern.
 *            3. wasDragged() unterdrückt den Klick, der nach dem Loslassen noch kommt.
 *            4. Ein Effekt klemmt die Position bei resize und bei jedem Öffnen/Schließen neu.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/admin/PocketCalculator.tsx
 * Braucht:   react 19 (geprüft mit 19.3.1); Klassen aus verschiebbares-schwebefenster.css. Die
 *            Rechenfunktion wird als Prop übergeben: `evaluate` und `formatResult` aus
 *            verschiebbares-schwebefenster.ts (Parser ohne eval) passen.
 * Starten:   In ein React-Projekt legen und einbinden:
 *              <FloatingCalculator evaluate={evaluate} format={formatResult} />
 *            In Next.js gehört 'use client' in die erste Zeile.
 * Geprüft:   ja, am 2026-11-15: mit esbuild 0.28 gebündelt (zusammen mit evaluate aus der .ts) und mit
 *            Playwright 1.63 (headless Chromium) in <StrictMode> geladen: Ziehen verschiebt und öffnet
 *            nicht, Klick öffnet, Position übersteht Neuladen, Verkleinern holt das Panel zurück,
 *            Tasten und Tastatur rechnen, Esc schließt nur den Rechner; `tsc --noEmit --strict`.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

// Abstand links/UNTEN: Knopf und Panel teilen dieselbe Ecke, das Panel wächst nach oben.
interface Position {
  left: number;
  bottom: number;
}

const DEFAULT_POSITION: Position = { left: 16, bottom: 16 };
const STORAGE_KEY = 'floating-calc-position';
const DRAG_THRESHOLD = 4;

function loadPosition(): Position {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Position | null;
    return saved && Number.isFinite(saved.left) && Number.isFinite(saved.bottom) ? saved : DEFAULT_POSITION;
  } catch {
    return DEFAULT_POSITION;
  }
}

/** Hält das Element im Fenster, auch nach Größenänderung oder auf einem kleineren Bildschirm. */
function clamp(position: Position, element: HTMLElement | null): Position {
  const width = element?.offsetWidth ?? 48;
  const height = element?.offsetHeight ?? 48;
  return {
    left: Math.round(Math.min(Math.max(0, position.left), Math.max(0, window.innerWidth - width))),
    bottom: Math.round(Math.min(Math.max(0, position.bottom), Math.max(0, window.innerHeight - height))),
  };
}

/**
 * Ziehen mit Maus oder Finger über Pointer Events (ein Satz Ereignisse für beides).
 * Die Ziehfläche braucht in der CSS `touch-action: none`, sonst scrollt der Browser stattdessen.
 */
function useDrag(box: RefObject<HTMLElement | null>, position: Position, setPosition: (p: Position) => void) {
  // Ref statt State: der Wert wird im Klick-Handler gelesen und soll kein Rendern auslösen.
  const moved = useRef(false);

  function onPointerDown(down: ReactPointerEvent<HTMLElement>) {
    if (down.button !== 0) return;
    const start = { x: down.clientX, y: down.clientY, ...position };
    moved.current = false;
    const target = down.currentTarget;
    target.setPointerCapture(down.pointerId);
    let last = position;

    // Native Listener für die Dauer EINER Geste statt onPointerMove als Prop: so sieht der Handler
    // die Startwerte dieser Geste und muss nicht bei jedem Rendern neu gebunden werden.
    const move = (event: PointerEvent) => {
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!moved.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved.current = true;
      last = clamp({ left: start.left + dx, bottom: start.bottom - dy }, box.current);
      setPosition(last);
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      if (moved.current) {
        // `last`, nicht `position`: der Zustand aus dem Render, in dem die Geste begann, ist veraltet.
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(last));
        } catch {
          /* privater Modus */
        }
      }
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  return { onPointerDown, wasDragged: () => moved.current };
}

const KEYS = ['C', '(', ')', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '%', '0', ',', '='];
const SPACED = new Set(['÷', '×', '−', '+']);

export function FloatingCalculator(props: { evaluate: (source: string) => number | null; format: (n: number) => string }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(DEFAULT_POSITION);
  const [expression, setExpression] = useState('');
  // Knopf und Panel sind verschiedene Elemente; der Ref zeigt auf das, was gerade sichtbar ist.
  const box = useRef<HTMLElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const drag = useDrag(box, position, setPosition);
  // Bildschirmtastatur würde den Rechner verdecken: auf Touch-Geräten nur die eigenen Tasten.
  const [touch] = useState(() => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches);
  const live = props.evaluate(expression); // abgeleitet, kein eigener Zustand

  // Gespeicherte Position erst nach dem Einhängen lesen.
  useEffect(() => setPosition(loadPosition()), []);

  // Bei Größenänderung und nach jedem Öffnen/Schließen zurück ins Fenster (das Panel ist größer
  // als der Knopf). requestAnimationFrame: erst messen, wenn das neue Element im DOM steht.
  useEffect(() => {
    const fit = () => setPosition((p) => clamp(p, box.current));
    const frame = requestAnimationFrame(fit);
    window.addEventListener('resize', fit);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fit);
    };
  }, [open]);

  useEffect(() => {
    if (open && !touch) input.current?.focus();
  }, [open, touch]);

  function press(key: string) {
    if (key === 'C') return setExpression('');
    if (key === '=') {
      if (live !== null) setExpression(props.format(live)); // mit dem Ergebnis weiterrechnen
      return;
    }
    setExpression((e) => e + (SPACED.has(key) ? ` ${key} ` : key));
    if (!touch) input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      // Esc schließt nur den Rechner, nicht den Dialog dahinter. React-Ereignisse sind delegiert;
      // um Listener am document zu stoppen, muss das NATIVE Ereignis angehalten werden.
      event.nativeEvent.stopPropagation();
      setOpen(false);
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      press('=');
    }
  }

  const place = { left: position.left, bottom: position.bottom };

  if (!open) {
    return (
      <button ref={(node) => { box.current = node; }} type="button" className="calc calc-fab" style={place}
        aria-label="Taschenrechner öffnen" title="Taschenrechner (zum Verschieben ziehen)"
        onPointerDown={drag.onPointerDown}
        // Nach dem Loslassen feuert trotzdem ein click: nur öffnen, wenn nicht gezogen wurde.
        onClick={() => { if (!drag.wasDragged()) setOpen(true); }}>
        ±
      </button>
    );
  }

  return (
    <section ref={(node) => { box.current = node; }} className="calc calc-panel" style={place} role="dialog" aria-label="Taschenrechner" onKeyDown={onKeyDown}>
      <header className="calc-grip" onPointerDown={drag.onPointerDown}>
        <span aria-hidden="true">⠿</span>
        {/* stopPropagation: ein Druck auf Schließen soll kein Ziehen beginnen. */}
        <button type="button" className="calc-close" aria-label="Schließen" onPointerDown={(e) => e.stopPropagation()} onClick={() => setOpen(false)}>×</button>
      </header>
      <input ref={input} className="calc-input" type="text" aria-label="Rechnung" autoComplete="off" spellCheck={false}
        inputMode={touch ? 'none' : undefined} value={expression} onChange={(e) => setExpression(e.target.value)} />
      <output className="calc-result" aria-live="polite">{live === null ? '' : `= ${props.format(live)}`}</output>
      <div className="calc-keys">
        {KEYS.map((key) => (
          <button key={key} type="button" className={key === '=' ? 'equals' : undefined} onClick={() => press(key)}>{key}</button>
        ))}
      </div>
    </section>
  );
}
