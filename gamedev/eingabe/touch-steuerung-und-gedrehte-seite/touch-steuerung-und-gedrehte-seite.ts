/*
 * Handy-Modus: Gerätewahl vor dem Laden, Vollbild und Querformat, gedrehte Seite als Ersatz, Touch-Stick
 *
 * Wozu:      Ein Querformat-Spiel soll auf dem Handy laufen. Vollbild und Querformat-Sperre gibt es nicht überall
 *            (iPhone, iframe). Als Ersatz wird die ganze Seite per CSS gedreht und jede Berührung umgerechnet.
 * Ablauf:    1. Startbildschirm fragt "Desktop oder Handy" (vorbelegt per Media Query, überspringbar mit ?mobile=1).
 *            2. Erst nach der Wahl startet das Spiel, damit Layout und Steuerung von Anfang an passen.
 *            3. Der Klick auf die Wahl ist die Nutzergeste für Vollbild + Querformat-Sperre.
 *            4. Klappt die Sperre nicht und das Gerät steht hochkant: Klasse `rot` auf <html>, CSS dreht den Body um 90°.
 *            5. Alles, was Bildschirmmaße oder Berührungspunkte braucht, geht durch `viewW`, `viewH` und `toView`.
 *            6. Lauf-Stick: erscheint dort, wo der Daumen aufsetzt; verfolgt genau diesen Finger über `identifier`.
 *            7. Aktions-Tasten im Bogen um die Ecke: tippen = sofort auslösen, ziehen = zielen, loslassen = auslösen,
 *               über dem ✕ loslassen = abbrechen.
 * Herkunft:  AoeGrinder: src/boot.ts, src/device.ts, src/mobile.ts, index.html (nur die CSS-Regeln der Touch-Steuerung)
 * Braucht:   nichts (Browser). Geprüft mit TypeScript 6 und Chromium (Playwright). Styles: touch-steuerung-und-gedrehte-seite.css
 *            (das Skript hängt die Datei selbst per <link> ein, sie muss neben der .js liegen).
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict touch-steuerung-und-gedrehte-seite.ts
 *            Seite mit <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
 *            und <script type="module" src="touch-steuerung-und-gedrehte-seite.js"></script> über einen lokalen Server öffnen.
 *            ?mobile=1 überspringt die Frage, ?mobile=1&selftest führt die Assertions aus (Touch-Gerät oder DevTools-Gerätemodus, hochkant).
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (Touch-Kontext 400x800, ?mobile=1&selftest)
 */

// ---- Gerät und Drehung (im Projekt ein eigenes Modul OHNE Importe, damit jedes andere Modul es gefahrlos nutzen kann) ----

export const device = {
  mobile: false,
  rotated: false,   // Handy hochkant ohne Querformat-Sperre: die Seite liegt um 90° gedreht
};

// Eigenschaften des Geräts fragen, nicht den User-Agent: kein Hover und grober Zeiger = Finger als Hauptzeiger.
// Ein Laptop mit Touchscreen fällt richtig heraus (dessen Hauptzeiger ist die Maus).
export const detectedMobile = (): boolean => matchMedia('(hover: none) and (pointer: coarse)').matches;

// Sichtbare Spielfläche. Bei gedrehter Seite sind Breite und Höhe vertauscht. Nirgends im Spiel direkt
// innerWidth/innerHeight lesen (Canvas-Größe, Kamera-Seitenverhältnis), sonst stimmt es nur ungedreht.
export const viewW = (): number => (device.rotated ? innerHeight : innerWidth);
export const viewH = (): number => (device.rotated ? innerWidth : innerHeight);

// Bildschirmpunkt (clientX/clientY, getBoundingClientRect) -> Punkt in der Seite, wie das Spiel sie sieht.
// Herleitung: der Body ist um seine linke obere Ecke 90° im Uhrzeigersinn gedreht und sitzt bei left: 100vw.
// Ein Seitenpunkt (px, py) landet auf dem Bildschirm bei (innerWidth - py, px). Hier steht die Umkehrung.
export const toView = (x: number, y: number): { x: number; y: number } => (device.rotated ? { x: y, y: innerWidth - x } : { x, y });

export function updateRotation(): void {
  device.rotated = device.mobile && innerHeight > innerWidth;
  document.documentElement.classList.toggle('rot', device.rotated);
}

// Vollbild und Querformat brauchen eine Nutzergeste. Ältere Safari-Versionen kennen nur die webkit-Namen.
// Jeder Schritt darf scheitern; am Ende entscheidet updateRotation, ob gedreht werden muss.
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FsDocument = Document & { webkitFullscreenElement?: Element | null };
export function goFullscreen(): void {
  const el: FsElement = document.documentElement;
  if (document.fullscreenElement || (document as FsDocument).webkitFullscreenElement) return;
  const request = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
  if (!request) return;
  // Promise.resolve: die webkit-Fassung gibt kein Promise zurück.
  Promise.resolve(request({ navigationUI: 'hide' }))
    .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape'))
    .catch(() => { /* ohne Erlaubnis bleibt es beim Fenster */ })
    .finally(updateRotation);
}

// ---- Touch-Steuerung -----------------------------------------------------------------------------------------------

// Dieselbe Form wie die Werte eines Gamepads: die Spiellogik liest nur `move` und weiß nichts von Touch.
export const touch = { move: { x: 0, y: 0 } };   // x rechts, y vorwärts (auf dem Bildschirm oben), Länge 0..1

const STICK_R = 60;    // px Ausschlag bis voll
const DRAG_PX = 14;    // ab hier gilt eine Berührung als Ziehen statt Tippen
const AIM_R = 90;      // px Ziehen bis volle Reichweite

const div = (className: string, parent: HTMLElement, id = ''): HTMLDivElement => {
  const el = document.createElement('div');
  el.className = className;
  if (id) el.id = id;
  return parent.appendChild(el);
};

// Lauf-Stick. Die Zone ist groß, der Stick springt beim Aufsetzen unter den Daumen: man muss nicht hinsehen.
function buildStick(layer: HTMLElement): { reset: () => void } {
  const zone = div('tzone', layer), base = div('tbase', zone), knob = div('tknob', base);
  let id = -1, originX = 0, originY = 0;
  const reset = (): void => { id = -1; touch.move.x = touch.move.y = 0; knob.style.transform = ''; base.style.cssText = ''; };

  // { passive: false } ist nötig, damit preventDefault wirken darf (Touch-Listener sind sonst oft passiv).
  zone.addEventListener('touchstart', e => {
    e.preventDefault();
    if (id >= 0) return;                               // Stick gehört schon einem Finger
    // changedTouches = die Finger DIESES Ereignisses. `touches[0]` wäre der älteste Finger der ganzen Seite,
    // also oft der Daumen der anderen Hand.
    const t = e.changedTouches[0], v = toView(t.clientX, t.clientY);
    const r = zone.getBoundingClientRect(), z = toView(r.left, r.top);
    // Achtung bei gedrehter Seite: (r.left, r.top) ist die linke obere Ecke AUF DEM BILDSCHIRM, das ist in der
    // Seite die linke UNTERE Ecke der Zone. Deshalb wird der Stick hier von unten her platziert.
    const fromLeft = v.x - z.x, fromBottom = device.rotated ? z.y - v.y : r.bottom - t.clientY;
    id = t.identifier; originX = v.x; originY = v.y;
    base.style.left = `${fromLeft}px`; base.style.bottom = `${fromBottom}px`; base.style.margin = '0 0 -60px -60px';
  }, { passive: false });

  zone.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier !== id) continue;               // nur der Finger, der den Stick hält
      const v = toView(t.clientX, t.clientY);
      let dx = v.x - originX, dy = v.y - originY;
      const d = Math.hypot(dx, dy);
      if (d > STICK_R) { dx *= STICK_R / d; dy *= STICK_R / d; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      touch.move.x = dx / STICK_R;
      touch.move.y = -dy / STICK_R;                    // Bildschirm-y zeigt nach unten, "vorwärts" ist oben
    }
  }, { passive: false });

  const end = (e: TouchEvent): void => { for (const t of e.changedTouches) if (t.identifier === id) reset(); };
  zone.addEventListener('touchend', end);
  zone.addEventListener('touchcancel', end);           // Anruf, Systemgeste: sonst läuft die Figur weiter
  return { reset };
}

type ButtonHandlers = {
  tap: () => void;                                     // kurz getippt: Schnellauslösung (z. B. auf das nächste Ziel)
  aim?: (dirX: number, dirY: number, len: number) => void;   // beim Ziehen, Richtung normiert, len 0..1
  release: (dirX: number, dirY: number, len: number) => void;
};

function buildButton(layer: HTMLElement, cancelEl: HTMLElement, label: string, h: ButtonHandlers): HTMLElement {
  const el = div('tbtn', layer);
  el.textContent = label;
  let id = -1, originX = 0, originY = 0, aiming = false, dir = { x: 0, y: -1 }, len = 0;

  // Liegt der Punkt über dem Abbrechen-Feld? Beide Ecken umrechnen und min/max nehmen: nach der Drehung
  // ist "links oben" des Rechtecks nicht mehr die kleinere Koordinate. 10 px Zugabe für dicke Daumen.
  const overCancel = (x: number, y: number): boolean => {
    const r = cancelEl.getBoundingClientRect(), a = toView(r.left, r.top), b = toView(r.right, r.bottom);
    return x >= Math.min(a.x, b.x) - 10 && x <= Math.max(a.x, b.x) + 10 && y >= Math.min(a.y, b.y) - 10 && y <= Math.max(a.y, b.y) + 10;
  };

  el.addEventListener('touchstart', e => {
    e.preventDefault(); e.stopPropagation();           // nicht an die Stick-Zone darunter weiterreichen
    if (id >= 0) return;
    const t = e.changedTouches[0], v = toView(t.clientX, t.clientY);
    id = t.identifier; originX = v.x; originY = v.y; aiming = false;
    el.classList.add('down');
  }, { passive: false });

  el.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier !== id) continue;
      const v = toView(t.clientX, t.clientY), dx = v.x - originX, dy = v.y - originY, d = Math.hypot(dx, dy);
      if (!aiming && d < DRAG_PX) continue;            // Zittern beim Tippen ist noch kein Ziehen
      aiming = true;
      cancelEl.hidden = false;
      dir = { x: dx / (d || 1), y: dy / (d || 1) };
      len = Math.min(1, d / AIM_R);
      cancelEl.classList.toggle('hot', overCancel(v.x, v.y));
      h.aim?.(dir.x, dir.y, len);
    }
  }, { passive: false });

  const end = (e: TouchEvent, cancelled: boolean): void => {
    for (const t of e.changedTouches) {
      if (t.identifier !== id) continue;
      id = -1;
      el.classList.remove('down');
      if (!aiming) { if (!cancelled) h.tap(); continue; }
      const v = toView(t.clientX, t.clientY), abort = cancelled || overCancel(v.x, v.y);
      cancelEl.hidden = true;
      cancelEl.classList.remove('hot');
      if (!abort) h.release(dir.x, dir.y, len);
    }
  };
  // Touch-Ereignisse gehen immer an das Element, auf dem der Finger AUFGESETZT hat. Deshalb kommt touchend hier an,
  // auch wenn der Finger längst woanders ist. (Bei Pointer-Ereignissen bräuchte man dafür setPointerCapture.)
  el.addEventListener('touchend', e => end(e, false));
  el.addEventListener('touchcancel', e => end(e, true));
  return el;
}

// Tasten im Bogen um eine Ecke: Winkel in Grad (0 = waagrecht nach innen, 90 = nach oben), Abstand in px vom Mittelpunkt.
function place(el: HTMLElement, side: 'left' | 'right', angle: number, radius: number, size: number, cx: number, cy: number): void {
  const rad = angle * Math.PI / 180, x = cx + Math.cos(rad) * radius - size / 2, y = cy + Math.sin(rad) * radius - size / 2;
  el.style.width = el.style.height = `${size}px`;
  el.style[side] = `calc(env(safe-area-inset-${side}, 0px) + ${x}px)`;
  el.style.bottom = `calc(env(safe-area-inset-bottom, 0px) + ${y}px)`;
}

const events: string[] = [];   // was die Tasten ausgelöst haben (Demo)

function buildTouchLayer(): void {
  const layer = div('', document.body, 'touchLayer');
  buildStick(layer);
  const cancelEl = div('', layer, 'tCancel');
  cancelEl.textContent = '✕';
  cancelEl.hidden = true;
  // Eine große Taste in der Ecke, drei kleinere im Bogen darum: alle liegen im Schwenkbereich des Daumens.
  const corner = { cx: 70, cy: 64 };
  ['A', 'B', 'C', 'D'].forEach((name, i) => {
    const el = buildButton(layer, cancelEl, name, {
      tap: () => events.push(`tap ${name}`),
      release: (x, y, len) => events.push(`cast ${name} ${x.toFixed(1)} ${y.toFixed(1)} ${len.toFixed(1)}`),
    });
    el.dataset.name = name;
    if (i === 0) place(el, 'right', 0, 0, 92, corner.cx, corner.cy);
    else place(el, 'right', [0, 45, 90][i - 1], 112, 62, corner.cx, corner.cy);
  });
  // Manche Browser verlassen das Vollbild von selbst (Zurück-Geste). Jede weitere Berührung holt es zurück.
  addEventListener('touchend', goFullscreen, { capture: true });
}

// ---- Stellvertreter für das Spiel ----------------------------------------------------------------------------------

const player = { x: 0.5, y: 0.5 };
function startGame(): void {
  const canvas = document.body.appendChild(document.createElement('canvas'));
  const g = canvas.getContext('2d')!;
  const resize = (): void => { canvas.width = viewW(); canvas.height = viewH(); };   // nie innerWidth direkt
  addEventListener('resize', resize);
  resize();
  if (device.mobile) buildTouchLayer();
  const keys = new Set<string>();
  addEventListener('keydown', e => keys.add(e.code));
  addEventListener('keyup', e => keys.delete(e.code));
  let last = performance.now();
  const frame = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const mx = touch.move.x || (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
    const my = touch.move.y || (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
    player.x = Math.min(1, Math.max(0, player.x + mx * dt * 0.4));
    player.y = Math.min(1, Math.max(0, player.y - my * dt * 0.4));
    g.fillStyle = '#1a1712';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#ffe27a';
    g.beginPath();
    g.arc(player.x * canvas.width, player.y * canvas.height, 14, 0, Math.PI * 2);
    g.fill();
    g.fillText(`${canvas.width} x ${canvas.height}${device.rotated ? ' (gedreht)' : ''}`, 12, 20);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---- Start: erst wählen, dann laden --------------------------------------------------------------------------------

function loadStyles(): Promise<void> {
  return new Promise(resolve => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('touch-steuerung-und-gedrehte-seite.css', import.meta.url).href;   // neben dem Skript, nicht neben der Seite
    link.onload = link.onerror = () => resolve();
    document.head.appendChild(link);
  });
}

async function boot(): Promise<void> {
  await loadStyles();
  const pick = (mobile: boolean): void => {
    device.mobile = mobile;
    document.getElementById('deviceModal')?.remove();
    if (mobile) {
      // Vor dem resize-Listener des Spiels anmelden: Listener laufen in Anmelde-Reihenfolge, und das Spiel soll
      // beim Resize schon die neue Lage lesen.
      addEventListener('resize', updateRotation);
      updateRotation();
      goFullscreen();          // wir sind im Klick-Handler: das ist die nötige Nutzergeste
    }
    // Im Projekt steht hier `await import('./main')`: das Spiel wird erst jetzt geladen und ausgewertet. Module, die
    // beim Laden schon Layout bauen oder Listener anmelden, sehen so von Anfang an die richtige Geräte-Art.
    startGame();
  };

  // ?mobile=1 oder ?mobile=0 überspringt die Frage: für Tests und als Weg in den Handy-Modus am Desktop.
  const auto = /[?&]mobile=([01])/.exec(location.search);
  if (auto) { pick(auto[1] === '1'); return; }

  const box = div('', document.body, 'deviceModal');
  const choices: [label: string, mobile: boolean][] = [['Desktop', false], ['Handy', true]];
  for (const [label, mobile] of choices) {
    const b = box.appendChild(document.createElement('button'));
    b.textContent = label;
    b.addEventListener('click', () => pick(mobile));
    if (mobile === detectedMobile()) b.autofocus = true;   // Erkennung belegt nur vor, der Mensch entscheidet
  }
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }
const near = (a: number, b: number, eps = 0.5): boolean => Math.abs(a - b) < eps;

function selftest(): void {
  assert(device.mobile && innerHeight > innerWidth, 'Test braucht ?mobile=1 und ein hochkantes Fenster');
  assert(device.rotated && document.documentElement.classList.contains('rot'), 'hochkant ohne Sperre: Seite gedreht');
  assert(viewW() === innerHeight && viewH() === innerWidth, 'Spielfläche ist das Querformat');
  const canvas = document.querySelector('canvas')!;
  assert(canvas.width === innerHeight && canvas.height === innerWidth, 'Canvas hat die gedrehten Maße');

  // toView gegen den Browser prüfen: ein Element an Seitenposition (10, 20) messen und zurückrechnen.
  const probe = document.body.appendChild(document.createElement('div'));
  probe.style.cssText = 'position: fixed; left: 10px; top: 20px; width: 30px; height: 4px;';
  const r = probe.getBoundingClientRect();
  assert(near(r.width, 4) && near(r.height, 30), 'gemessenes Rechteck ist gedreht (30x4 wird 4x30)');
  const p = toView(r.right, r.top);                  // Seiten-Ecke links oben liegt auf dem Bildschirm rechts oben
  assert(near(p.x, 10) && near(p.y, 20), `toView kehrt die CSS-Drehung um (${p.x}, ${p.y})`);
  probe.remove();

  const fire = (el: Element, type: string, id: number, x: number, y: number): void => {
    const t = new Touch({ identifier: id, target: el, clientX: x, clientY: y });
    el.dispatchEvent(new TouchEvent(type, { changedTouches: [t], touches: type === 'touchend' ? [] : [t], bubbles: true, cancelable: true }));
  };
  // Seitenpunkt -> Bildschirmpunkt (Umkehrung von toView), um Finger an Seitenpositionen zu setzen.
  const toScreen = (x: number, y: number): [number, number] => [innerWidth - y, x];

  // Stick: Finger in der Zone aufsetzen, 60 px nach rechts (in der Seite) ziehen.
  const zone = document.querySelector('.tzone')!, base = document.querySelector<HTMLElement>('.tbase')!;
  fire(zone, 'touchstart', 1, ...toScreen(100, 300));
  const b = base.getBoundingClientRect(), mid = toView(b.left + b.width / 2, b.top + b.height / 2);
  assert(near(mid.x, 100, 2) && near(mid.y, 300, 2), `Stick erscheint unter dem Daumen (${mid.x}, ${mid.y})`);
  fire(zone, 'touchmove', 1, ...toScreen(160, 300));
  assert(near(touch.move.x, 1, 0.01) && near(touch.move.y, 0, 0.01), 'in der Seite nach rechts = move.x 1');
  fire(zone, 'touchmove', 1, ...toScreen(100, 100));
  assert(near(touch.move.x, 0, 0.01) && near(touch.move.y, 1, 0.01), 'nach oben = vorwärts, auf den Radius gekappt');
  fire(zone, 'touchmove', 7, ...toScreen(0, 0));
  assert(near(touch.move.y, 1, 0.01), 'fremder Finger bewegt den Stick nicht');
  fire(zone, 'touchend', 1, ...toScreen(100, 100));
  assert(touch.move.x === 0 && touch.move.y === 0, 'losgelassen: Stick neutral');

  // Taste: tippen, ziehen + loslassen, ziehen + über ✕ loslassen.
  const btn = document.querySelector('[data-name="A"]')!, cancelEl = document.getElementById('tCancel')!;
  fire(btn, 'touchstart', 2, ...toScreen(700, 330));
  fire(btn, 'touchmove', 2, ...toScreen(705, 330));
  fire(btn, 'touchend', 2, ...toScreen(705, 330));
  assert(events.at(-1) === 'tap A', '5 px Zittern bleibt ein Tippen');
  fire(btn, 'touchstart', 2, ...toScreen(700, 330));
  fire(btn, 'touchmove', 2, ...toScreen(700, 240));
  assert(!cancelEl.hidden, 'beim Ziehen erscheint das Abbrechen-Feld');
  fire(btn, 'touchend', 2, ...toScreen(700, 240));
  assert(events.at(-1) === 'cast A 0.0 -1.0 1.0', `Ziehen nach oben zielt nach oben, volle Länge (${events.at(-1)})`);
  assert(cancelEl.hidden === true, 'Abbrechen-Feld wieder weg');
  fire(btn, 'touchstart', 2, ...toScreen(700, 330));
  fire(btn, 'touchmove', 2, ...toScreen(700, 300));   // erst ziehen: das versteckte Feld hat noch keine messbare Lage
  const c = cancelEl.getBoundingClientRect(), cv = toView(c.left + c.width / 2, c.top + c.height / 2);
  fire(btn, 'touchmove', 2, ...toScreen(cv.x, cv.y));
  assert(cancelEl.classList.contains('hot'), 'Finger über ✕ wird hervorgehoben');
  const before = events.length;
  fire(btn, 'touchend', 2, ...toScreen(cv.x, cv.y));
  assert(events.length === before, 'über ✕ losgelassen: nichts ausgelöst');
  console.log('OK touch-steuerung-und-gedrehte-seite');
}

void boot().then(() => { if (new URLSearchParams(location.search).has('selftest')) selftest(); });
