/*
 * Virtueller Joystick für Touch-Geräte, der Tastatur-Ereignisse simuliert (React-Fassung)
 *
 * Wozu:      Dieselbe Logik wie touch-joystick-ueber-emulator.ts, als React-Komponente: ein Overlay mit zwei
 *            Daumen-Sticks über einem eingebetteten Spiel, das nur Tastatur kennt.
 * Ablauf:    1. `useStick` liefert Ref und Pointer-Handler für einen Stick; die Auslenkung wird zu einer Tastenmenge.
 *            2. Die gehaltenen Tasten liegen in einem `useRef` (kein State: sie ändern nichts an der Anzeige,
 *               ein Re-Render bei jeder Fingerbewegung wäre verschwendet).
 *            3. Der Knubbel wird direkt über `style.transform` bewegt, aus demselben Grund.
 *            4. Beim Abhängen der Komponente werden alle Tasten losgelassen.
 *            5. Das Overlay ist per CSS nur bei `pointer: coarse` sichtbar.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/easter/DoomEgg.tsx
 * Braucht:   react 19 (geprüft gegen @types/react 19.3). Klassen aus touch-joystick-ueber-emulator.css im selben Ordner;
 *            im Projekt die CSS-Datei global einbinden oder per `import './touch-joystick-ueber-emulator.css'` (Bundler).
 * Starten:   In einem React/Next-Projekt: <TouchControls frameRef={ref} /> in den Rahmen des Spiels setzen
 *            (Rahmen mit `position: relative`). In Next.js gehört die Datei in eine Client-Komponente.
 *            Nicht zusammen mit der .ts im selben Ordner bauen: beide würden dieselbe .js erzeugen.
 * Geprüft:   nein, nur Typprüfung am 2026-11-16 mit
 *            tsc --noEmit --strict --jsx react-jsx --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck
 *            (nicht im Browser ausgeführt; die Logik ist in der .ts-Fassung mit Playwright geprüft)
 */
'use client';

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

type Key = readonly [key: string, code: string];
const UP: Key = ['ArrowUp', 'ArrowUp'], DOWN: Key = ['ArrowDown', 'ArrowDown'];
const LEFT: Key = ['ArrowLeft', 'ArrowLeft'], RIGHT: Key = ['ArrowRight', 'ArrowRight'];
const FIRE: Key = ['Control', 'ControlLeft'], USE: Key = [' ', 'Space'];
const ESCAPE: Key = ['Escape', 'Escape'], ENTER: Key = ['Enter', 'Enter'];

// Simulierte Ereignisse haben `isTrusted === false`. Ein Handler der Seite, der nur auf die echte Escape-Taste
// reagieren soll, prüft das: sonst schließt der ESC-Knopf des Overlays das Spiel, statt ins Spielmenü zu gehen.
function sendKey(type: 'keydown' | 'keyup', [key, code]: Key): void {
  window.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
}

// Gleicht gehaltene gegen gewünschte Tasten ab: erst loslassen, dann drücken, Gleiches bleibt unberührt.
function useHeldKeys(): (wanted: readonly Key[]) => void {
  const held = useRef(new Map<string, Key>());
  const set = useCallback((wanted: readonly Key[]) => {
    const codes = new Set(wanted.map(k => k[1]));
    for (const [code, k] of held.current) if (!codes.has(code)) { held.current.delete(code); sendKey('keyup', k); }
    for (const k of wanted) if (!held.current.has(k[1])) { held.current.set(k[1], k); sendKey('keydown', k); }
  }, []);
  // Wird das Overlay entfernt, während ein Finger aufliegt, käme nie ein pointerup: hier aufräumen.
  useEffect(() => () => set([]), [set]);
  return set;
}

type ToKeys = (dx: number, dy: number, touching: boolean) => readonly Key[];

function useStick(toKeys: ToKeys) {
  const baseRef = useRef<HTMLDivElement>(null);
  const nubRef = useRef<HTMLDivElement>(null);
  const pointerId = useRef<number | null>(null);
  const setKeys = useHeldKeys();

  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const base = baseRef.current;
    if (!base || e.pointerId !== pointerId.current) return;
    const rect = base.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2), dy = e.clientY - (rect.top + rect.height / 2);
    const r = Math.min(Math.hypot(dx, dy), rect.width * 0.4), angle = Math.atan2(dy, dx);
    if (nubRef.current) nubRef.current.style.transform = `translate(${Math.cos(angle) * r}px, ${Math.sin(angle) * r}px)`;
    setKeys(toKeys(dx / rect.width, dy / rect.width, true));
  };
  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (pointerId.current !== null) return;
    pointerId.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);   // Bewegungen kommen weiter an, auch außerhalb des Sticks
    onMove(e);
  };
  const onEnd = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.pointerId !== pointerId.current) return;
    pointerId.current = null;
    setKeys(toKeys(0, 0, false));
    if (nubRef.current) nubRef.current.style.transform = 'translate(0, 0)';
  };
  // pointercancel nicht vergessen (Anruf, Systemgeste): sonst bleibt die Taste hängen.
  return { baseRef, nubRef, handlers: { onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onEnd, onPointerCancel: onEnd } };
}

const MOVE_DEAD = 0.15, ACTION_DEAD = 0.12;
const moveKeys: ToKeys = (dx, dy, touching) => {
  if (!touching || Math.hypot(dx, dy) < MOVE_DEAD) return [];
  const keys: Key[] = [];
  if (dy < -MOVE_DEAD) keys.push(UP);
  if (dy > MOVE_DEAD) keys.push(DOWN);
  if (dx < -MOVE_DEAD) keys.push(LEFT);
  if (dx > MOVE_DEAD) keys.push(RIGHT);
  return keys;
};
// Berühren feuert, nach oben geschoben kommt "Benutzen" dazu.
const actionKeys: ToKeys = (_dx, dy, touching) => (!touching ? [] : dy < -ACTION_DEAD ? [FIRE, USE] : [FIRE]);

function Stick({ toKeys }: { toKeys: ToKeys }) {
  const { baseRef, nubRef, handlers } = useStick(toKeys);
  return (
    <div ref={baseRef} className="pad-stick" {...handlers}>
      <div ref={nubRef} className="pad-nub" />
    </div>
  );
}

function KeyButton({ k, className, children }: { k: Key; className: string; children: string }) {
  const setKeys = useHeldKeys();
  return (
    <button
      className={className}
      onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setKeys([k]); }}
      onPointerUp={() => setKeys([])}
      onPointerCancel={() => setKeys([])}
    >
      {children}
    </button>
  );
}

export function TouchControls({ frameRef }: { frameRef: RefObject<HTMLElement | null> }) {
  // Vollbild und Querformat-Sperre brauchen eine Nutzergeste und dürfen fehlschlagen (iOS, Desktop).
  async function toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); return; }
      await (frameRef.current ?? document.documentElement).requestFullscreen();
      const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      await orientation.lock?.('landscape');
    } catch { /* nicht verfügbar oder abgelehnt */ }
  }

  return (
    <div className="pad-overlay" aria-hidden="true">
      <div className="pad-top">
        <KeyButton k={ESCAPE} className="pad-btn">ESC</KeyButton>
        <button className="pad-btn" onPointerDown={e => { e.preventDefault(); void toggleFullscreen(); }}>⛶</button>
      </div>
      <div className="pad-row">
        <Stick toKeys={moveKeys} />
        <KeyButton k={ENTER} className="pad-btn pad-btn-round">↵</KeyButton>
        <Stick toKeys={actionKeys} />
      </div>
    </div>
  );
}
