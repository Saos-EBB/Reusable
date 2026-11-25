/*
 * HUD frei verschiebbar: Elemente in Wrappern, Lage in Prozent ab Anker, Overrides im Storage
 *
 * Wozu:      Spieler sollen Lebensbalken, Karte, Leiste selbst anordnen können, und die Anordnung soll jede
 *            Fenstergröße überstehen. Mitgelieferte Layouts bleiben dabei unangetastet.
 * Ablauf:    1. Jedes HUD-Element wird in einen Wrapper mit `position: fixed` gesteckt. Nur der Wrapper wird bewegt.
 *            2. Eine Lage (Placement) = Anker (eine von 9 Bildschirmstellen) + x/y in Prozent vom Bildschirm + Größe.
 *            3. Gültige Lage = Lage aus dem aktiven Layout, darüber die eigene Änderung (Override) für dieses Layout.
 *            4. Overrides liegen pro Layout getrennt in den UI-Einstellungen (ein localStorage-Eintrag).
 *            5. Einstellungen laden: Standardwerte, darüber nur die bekannten Felder aus dem Speicher; gespeicherte Lagen
 *               werden je Eintrag geprüft (Anker bekannt, Zahlen endlich, Größe geklemmt), Kaputtes fällt auf das Layout zurück.
 *            6. Bearbeiten-Modus: ziehen (Raster 0,5 %, Shift = frei), Mausrad = Größe, H = ein/aus, Rechtsklick = zurück auf Layout.
 *            7. Jede Änderung löst das Ereignis `uisettings` aus; darauf hin wird alles neu platziert.
 * Herkunft:  AoeGrinder: src/ui/hud/layout.ts, src/ui/hud/presets.ts, src/ui/uiSettings.ts
 * Braucht:   nichts (Browser). Geprüft mit TypeScript 6 und Chromium (Playwright). Styles: hud-layout-editor.css
 *            (das Skript hängt die Datei selbst per <link> ein, sie muss neben der .js liegen).
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict hud-layout-editor.ts
 *            Seite mit <script type="module" src="hud-layout-editor.js"></script> über einen lokalen Server öffnen.
 *            Die Seite startet im Bearbeiten-Modus; mit ?selftest laufen die Assertions.
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (?selftest);
 *            die Prüfung gespeicherter Lagen am 2026-11-25 in Node 22 mit nachgebauten Browser-Objekten
 */

// ---- UI-Einstellungen: ein Speicher-Eintrag, Standardwerte als Schema ----------------------------------------------

type Anchor = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
type Placement = { anchor: Anchor; x: number; y: number; scale: number; hidden?: boolean };
type HudId = 'hp' | 'mana' | 'minimap' | 'hotbar';
type Layout = Partial<Record<HudId, Placement>>;

const UI_DEFAULTS = {
  layout: 'classic',
  hudScale: 100,                                               // % für das ganze HUD
  hudOverrides: {} as Record<string, Layout>,                  // Layout-ID -> eigene Lagen
};
type UiSettings = typeof UI_DEFAULTS;
const STORAGE_KEY = 'demo.ui.v1';

// Nur Felder übernehmen, die es in den Standardwerten gibt. Alte, umbenannte oder fremde Felder verschwinden so beim
// nächsten Speichern von selbst, und ein neues Feld bekommt bei alten Spielständen automatisch seinen Standard.
function clean(raw: unknown): Partial<UiSettings> {
  if (!raw || typeof raw !== 'object') return {};
  const out = Object.fromEntries(Object.entries(raw).filter(([k]) => k in UI_DEFAULTS)) as Partial<UiSettings>;
  // Verschachteltes prüfen: ein `hudOverrides: null` im Speicher würde später bei jedem Zugriff werfen.
  if (!out.hudOverrides || typeof out.hudOverrides !== 'object') delete out.hudOverrides;
  else out.hudOverrides = cleanOverrides(out.hudOverrides);
  if (typeof out.layout !== 'string') delete out.layout;
  // Zahlen müssen endlich sein (NaN gäbe "scale(NaN)") und werden in den Bereich geklemmt, den die Oberfläche selbst erlaubt.
  if (typeof out.hudScale !== 'number' || !Number.isFinite(out.hudScale)) delete out.hudScale;
  else out.hudScale = Math.min(200, Math.max(50, out.hudScale));
  return out;
}

// Jede gespeicherte Lage einzeln prüfen: ein unbekannter Anker ("zz") ließe `ANCHORS[p.anchor]` in place() mit
// TypeError scheitern, und place() läuft beim Start und bei jedem 'uisettings': das HUD bliebe kaputt, solange der
// Eintrag im Speicher steht. Kaputte Lagen (und unbekannte HUD-Elemente, Layouts ohne Objekt) fallen weg; für sie
// gilt dann das Layout. Alles steht weiter unten (ANCHORS, SCALE, HUD_NAMES): darum wird `ui` erst dort geladen.
function cleanPlacement(raw: unknown): Partial<Placement> | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>, out: Partial<Placement> = {};
  if ('anchor' in p) {
    if (typeof p.anchor !== 'string' || !Object.hasOwn(ANCHORS, p.anchor)) return null;
    out.anchor = p.anchor as Anchor;
  }
  for (const k of ['x', 'y'] as const) {
    if (!(k in p)) continue;
    const v = p[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 500) return null;   // Prozent; weiter weg ist unsichtbar
    out[k] = v;
  }
  if ('scale' in p) {
    if (typeof p.scale !== 'number' || !Number.isFinite(p.scale)) return null;
    out.scale = Math.min(SCALE.max, Math.max(SCALE.min, p.scale));
  }
  if ('hidden' in p) {
    if (typeof p.hidden !== 'boolean') return null;
    out.hidden = p.hidden;
  }
  return out;
}
function cleanOverrides(raw: object): Record<string, Layout> {
  const out: Record<string, Layout> = {};
  for (const [layoutId, layout] of Object.entries(raw)) {
    if (!layout || typeof layout !== 'object') continue;
    const mine: Layout = {};
    for (const [id, placement] of Object.entries(layout)) {
      const clean = Object.hasOwn(HUD_NAMES, id) ? cleanPlacement(placement) : null;
      if (clean) mine[id as HudId] = clean as Placement;
    }
    out[layoutId] = mine;
  }
  return out;
}
function loadUi(): UiSettings {
  try { return { ...UI_DEFAULTS, ...clean(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')) }; }
  catch { return { ...UI_DEFAULTS }; }                         // kaputtes JSON, gesperrter Storage
}
// `let ui = loadUi();` steht weiter unten, nach ANCHORS, HUD_NAMES und SCALE, die das Prüfen braucht.

// Einziger Schreibweg: setzen, speichern, Bescheid sagen. Wer etwas darstellt, hört auf 'uisettings'.
function setUi<K extends keyof UiSettings>(key: K, value: UiSettings[K]): void {
  ui[key] = value;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(ui)); } catch { /* gilt dann nur für diese Sitzung */ }
  dispatchEvent(new Event('uisettings'));
}

// ---- Layouts -------------------------------------------------------------------------------------------------------

// Anker als Bruchteil des Bildschirms. x/y einer Lage zählen von dort: bei `br` ist x = -2 "2 % links vom rechten Rand".
const ANCHORS: Record<Anchor, [number, number]> = {
  tl: [0, 0], t: [0.5, 0], tr: [1, 0], l: [0, 0.5], c: [0.5, 0.5], r: [1, 0.5], bl: [0, 1], b: [0.5, 1], br: [1, 1],
};

// Layouts entwirft man in Pixeln auf einem Mockup fester Größe. Diese Funktion rechnet einen Mockup-Punkt in
// Prozent ab Anker um, damit in den Tabellen lesbare Pixelwerte stehen.
const MOCK_W = 1280, MOCK_H = 720;
function pt(anchor: Anchor, px: number, py: number, scale = 1): Placement {
  const [fx, fy] = ANCHORS[anchor], r2 = (v: number): number => Math.round(v * 100) / 100;
  return { anchor, x: r2((px - MOCK_W * fx) / MOCK_W * 100), y: r2((py - MOCK_H * fy) / MOCK_H * 100), scale };
}

const LAYOUTS: Record<string, Layout> = {
  classic: { hp: pt('bl', 26, 700), mana: pt('br', 1254, 700), minimap: pt('tr', 1260, 20), hotbar: pt('b', 640, 700) },
  compact: { hp: pt('tl', 20, 20, 0.8), mana: pt('tl', 20, 50, 0.8), minimap: pt('tr', 1260, 20, 0.7), hotbar: pt('b', 640, 705, 0.8) },
};
const HUD_NAMES: Record<HudId, string> = { hp: 'Leben', mana: 'Mana', minimap: 'Karte', hotbar: 'Leiste' };

const overridesNow = (): Layout => ui.hudOverrides[ui.layout] ?? {};

// Gültige Lage: Layout, darüber die eigene Änderung. Die Layout-Tabelle selbst wird nie verändert:
// "zurücksetzen" heißt deshalb nur "Override löschen".
function placementOf(id: HudId): Placement | undefined {
  const base = LAYOUTS[ui.layout]?.[id], own = overridesNow()[id];
  return base || own ? { ...base, ...own } as Placement : undefined;
}

// Immer neue Objekte bauen statt das gespeicherte zu ändern: so kann nichts halb geändert im Speicher landen.
function saveOverride(id: HudId, p: Placement | null): void {
  const all = { ...ui.hudOverrides }, mine = { ...(all[ui.layout] ?? {}) };
  if (p) mine[id] = { ...p }; else delete mine[id];
  all[ui.layout] = mine;
  setUi('hudOverrides', all);
}

// ---- Wrapper und Platzierung ---------------------------------------------------------------------------------------

const wrappers = new Map<HudId, HTMLElement>();

// Das vorhandene Element bleibt, wie es ist; es bekommt nur eine Hülle. So muss kein HUD-Teil wissen, dass es
// verschiebbar ist, und die Lage wird an genau einer Stelle gesetzt.
function registerHudElement(id: HudId, inner: HTMLElement): HTMLElement {
  const w = document.createElement('div');
  w.className = 'hudEl';
  w.dataset.hud = id;
  w.dataset.name = HUD_NAMES[id];
  inner.replaceWith(w);
  w.append(inner);
  wrappers.set(id, w);
  bindEdit(id, w);
  place(id);
  return w;
}

function place(id: HudId): void {
  const w = wrappers.get(id), p = placementOf(id);
  if (!w) return;
  w.classList.toggle('hudOff', !p || !!p.hidden);
  if (!p) return;
  const [fx, fy] = ANCHORS[p.anchor];
  // left/top in Prozent setzen den ANKERPUNKT des Elements. translate(-fx, -fy) zieht das Element so, dass seine
  // entsprechende Ecke auf diesem Punkt liegt (bei `br` die rechte untere). Der transform-origin liegt auf derselben
  // Ecke, damit das Skalieren das Element nicht von seinem Rand wegschiebt.
  // Weil alles in Prozent steht, rechnet der Browser bei jeder Fenstergröße selbst neu: kein resize-Listener nötig.
  Object.assign(w.style, {
    left: `${fx * 100 + p.x}%`,
    top: `${fy * 100 + p.y}%`,
    transform: `translate(${-fx * 100}%, ${-fy * 100}%) scale(${p.scale * ui.hudScale / 100})`,
    transformOrigin: `${fx * 100}% ${fy * 100}%`,
  });
}
function applyLayout(): void { for (const id of wrappers.keys()) place(id); }
addEventListener('uisettings', applyLayout);

// ---- Bearbeiten-Modus ----------------------------------------------------------------------------------------------

const SNAP = 0.5;                                  // Raster in %
const SCALE = { min: 0.5, max: 2, step: 0.05 };
let ui = loadUi();                                 // erst hier: clean() braucht ANCHORS, HUD_NAMES und SCALE
let editing = false, hover: HudId | null = null;
let drag: { id: HudId; x: number; y: number; start: Placement; now?: Placement } | null = null;

export function setHudEdit(on: boolean): void {
  editing = on;
  drag = null;
  document.body.classList.toggle('hudEdit', on);
  const bar = document.getElementById('hudEditBar');
  if (bar) bar.hidden = !on;
}

const snap = (v: number, free: boolean): number => (free ? Math.round(v * 10) / 10 : Math.round(v / SNAP) * SNAP);

function bindEdit(id: HudId, w: HTMLElement): void {
  // `true` = Capture-Phase: der Wrapper bekommt das Ereignis VOR seinem Inhalt und kann es dort stoppen.
  // Außerhalb des Bearbeiten-Modus tun alle Handler nichts, das Element funktioniert normal.
  w.addEventListener('pointerdown', e => {
    if (!editing || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const p = placementOf(id) ?? { anchor: 'c', x: 0, y: 0, scale: 1 };
    drag = { id, x: e.clientX, y: e.clientY, start: { ...p } };
  }, true);
  w.addEventListener('click', e => { if (editing) { e.preventDefault(); e.stopPropagation(); } }, true);
  w.addEventListener('wheel', e => {
    if (!editing) return;
    e.preventDefault();
    const p = placementOf(id);
    if (!p) return;
    const s = Math.min(SCALE.max, Math.max(SCALE.min, p.scale - Math.sign(e.deltaY) * SCALE.step));
    saveOverride(id, { ...p, scale: Math.round(s * 100) / 100 });   // runden, sonst sammeln sich 0.7000000001 an
  }, { passive: false });                          // passive: false, sonst darf preventDefault das Scrollen nicht stoppen
  w.addEventListener('contextmenu', e => {
    if (!editing) return;
    e.preventDefault(); e.stopPropagation();
    saveOverride(id, null);                        // zurück auf die Lage des Layouts
  }, true);
  w.addEventListener('pointerenter', () => { hover = id; });
  w.addEventListener('pointerleave', () => { if (hover === id) hover = null; });
}

// move/up am Fenster, nicht am Wrapper: beim schnellen Ziehen verlässt der Zeiger das Element.
addEventListener('pointermove', e => {
  if (!drag) return;
  const p: Placement = {
    ...drag.start,
    x: snap(drag.start.x + (e.clientX - drag.x) / innerWidth * 100, e.shiftKey),    // Pixelweg -> Prozent vom Bildschirm
    y: snap(drag.start.y + (e.clientY - drag.y) / innerHeight * 100, e.shiftKey),
  };
  drag.now = p;
  const w = wrappers.get(drag.id), [fx, fy] = ANCHORS[p.anchor];
  if (!w) return;
  w.style.left = `${fx * 100 + p.x}%`;             // beim Ziehen nur verschieben; gespeichert wird einmal beim Loslassen
  w.style.top = `${fy * 100 + p.y}%`;
});
addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.now) saveOverride(drag.id, drag.now);   // ohne Bewegung (reiner Klick) entsteht kein Override
  drag = null;
});
addEventListener('keydown', e => {
  if (!editing || e.code !== 'KeyH' || !hover) return;
  e.preventDefault(); e.stopImmediatePropagation();   // die Spiel-Belegung von H soll hier nicht auslösen
  const p = placementOf(hover);
  if (p) saveOverride(hover, { ...p, hidden: !p.hidden });
}, true);

// Alle eigenen Änderungen des aktiven Layouts verwerfen. Die anderer Layouts bleiben.
function resetLayout(): void {
  const all = { ...ui.hudOverrides };
  delete all[ui.layout];
  setUi('hudOverrides', all);
}

// ---- Demo-Seite ----------------------------------------------------------------------------------------------------

function build(): void {
  const html: Record<HudId, string> = {
    hp: '<div class="bar"></div>', mana: '<div class="bar mana"></div>', minimap: '<div class="map"></div>',
    hotbar: '<div class="slots"><i></i><i></i><i></i><i></i><i></i></div>',
  };
  for (const id of Object.keys(html) as HudId[]) {
    document.body.insertAdjacentHTML('beforeend', html[id]);
    registerHudElement(id, document.body.lastElementChild as HTMLElement);
  }
  document.body.insertAdjacentHTML('beforeend', `<div id="hudEditBar" hidden>Ziehen = verschieben (Shift = ohne Raster) · Mausrad = Größe ·
    H = ein/aus · Rechtsklick = zurück<br><button id="swap">Layout wechseln</button><button id="reset">Zurücksetzen</button><button id="done">Fertig</button></div>`);
  document.getElementById('swap')?.addEventListener('click', () => setUi('layout', ui.layout === 'classic' ? 'compact' : 'classic'));
  document.getElementById('reset')?.addEventListener('click', resetLayout);
  document.getElementById('done')?.addEventListener('click', () => setHudEdit(false));
  setHudEdit(true);
}

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }
const near = (a: number, b: number, eps = 1): boolean => Math.abs(a - b) <= eps;

function selftest(): void {
  const el = (id: HudId): HTMLElement => wrappers.get(id)!;
  const pointer = (target: EventTarget, type: string, x: number, y: number, init: PointerEventInit = {}): void => {
    target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true, ...init }));
  };

  // Verankerung: Mana hängt rechts unten, sein rechter unterer Punkt liegt 26 Mockup-Pixel vom Rand.
  let r = el('mana').getBoundingClientRect();
  assert(near(r.right, innerWidth * 1254 / 1280) && near(r.bottom, innerHeight * 700 / 720), 'rechte untere Ecke sitzt auf dem Ankerpunkt');
  assert(el('mana').style.left.endsWith('%'), 'Lage steht in Prozent: übersteht jede Fenstergröße');

  // Ziehen: 10 % der Breite nach rechts, 5,3 % der Höhe nach unten. Raster 0,5 %.
  const before = placementOf('hp')!;
  r = el('hp').getBoundingClientRect();
  pointer(el('hp'), 'pointerdown', r.left + 5, r.top + 5);
  pointer(window, 'pointermove', r.left + 5 + innerWidth * 0.1, r.top + 5 + innerHeight * 0.053);
  assert(ui.hudOverrides.classic === undefined, 'während des Ziehens wird nichts gespeichert');
  pointer(window, 'pointerup', 0, 0);
  const moved = placementOf('hp')!;
  assert(near(moved.x, before.x + 10, 0.26) && near(moved.y, before.y + 5.5, 0.26), `verschoben und eingerastet (${moved.x}, ${moved.y})`);
  assert(Math.abs(moved.x / SNAP - Math.round(moved.x / SNAP)) < 1e-9, 'x liegt auf dem Raster');
  assert(LAYOUTS.classic.hp!.x === before.x, 'die Layout-Tabelle bleibt unverändert');

  // Reiner Klick erzeugt keinen Override.
  r = el('minimap').getBoundingClientRect();
  pointer(el('minimap'), 'pointerdown', r.left + 5, r.top + 5);
  pointer(window, 'pointerup', r.left + 5, r.top + 5);
  assert(overridesNow().minimap === undefined, 'Klick ohne Bewegung speichert nichts');

  // Mausrad: Größe. Um die verankerte Ecke skaliert, also bleibt die rechte obere Ecke der Karte stehen.
  const corner = el('minimap').getBoundingClientRect();
  el('minimap').dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
  assert(placementOf('minimap')!.scale === 1.05, 'Mausrad nach oben vergrößert um einen Schritt');
  r = el('minimap').getBoundingClientRect();
  assert(near(r.right, corner.right) && near(r.top, corner.top) && r.width > corner.width, 'Anker-Ecke bleibt beim Skalieren stehen');

  // H blendet das Element unter dem Zeiger aus; im Bearbeiten-Modus bleibt es greifbar.
  el('hotbar').dispatchEvent(new PointerEvent('pointerenter'));
  dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH', cancelable: true }));
  assert(placementOf('hotbar')!.hidden === true && el('hotbar').classList.contains('hudOff'), 'H blendet aus');
  assert(getComputedStyle(el('hotbar')).display === 'block', 'im Bearbeiten-Modus weiter sichtbar');
  setHudEdit(false);
  assert(getComputedStyle(el('hotbar')).display === 'none', 'im Spiel wirklich weg');
  setHudEdit(true);

  // Overrides gelten pro Layout.
  setUi('layout', 'compact');
  assert(placementOf('hp')!.anchor === 'tl' && overridesNow().hp === undefined, 'anderes Layout: eigene Änderungen gelten dort nicht');
  setUi('layout', 'classic');
  assert(placementOf('hp')!.x === moved.x, 'zurück im ersten Layout ist die Änderung wieder da');

  // Rechtsklick: zurück auf das Layout.
  el('hp').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  assert(placementOf('hp')!.x === before.x, 'Rechtsklick setzt ein Element zurück');

  // Speicher: neu laden behält Overrides, verwirft Unbekanntes, übersteht Müll.
  const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as Record<string, unknown>;
  stored.oldField = 123;
  delete stored.hudScale;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  ui = loadUi();
  assert(!('oldField' in ui), 'unbekanntes Feld verworfen');
  assert(ui.hudScale === 100, 'fehlendes Feld bekommt den Standard');
  assert(ui.hudOverrides.classic.minimap!.scale === 1.05, 'Overrides überleben das Neuladen');
  localStorage.setItem(STORAGE_KEY, '{"hudOverrides":null,"layout":"compact"}');
  ui = loadUi();
  assert(ui.layout === 'compact' && typeof ui.hudOverrides === 'object' && ui.hudOverrides !== null, 'falsche Form im Speicher wird abgefangen');
  localStorage.setItem(STORAGE_KEY, 'kein json');
  assert(loadUi().layout === 'classic', 'kaputtes JSON: Standardwerte');

  // Gültiges JSON mit kaputten Lagen: unbekannter Anker, null/Text statt Zahl, riesige Größe, unbekanntes Element.
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    layout: 'classic', hudScale: 'groß',
    hudOverrides: { classic: {
      hp: { anchor: 'zz', x: 1, y: 1, scale: 1 }, mana: { anchor: 'tl', x: null, y: 1, scale: 1 },
      hotbar: { x: '5' }, ghost: { anchor: 'tl', x: 0, y: 0, scale: 1 }, minimap: { anchor: 'tr', x: 1, y: 2, scale: 99 },
    }, compact: 5 },
  }));
  ui = loadUi();
  applyLayout();   // wirft nicht, obwohl der Speicher kaputte Lagen enthält
  assert(ui.hudScale === 100, 'hudScale mit falschem Typ: Standard');
  assert(placementOf('hp')!.anchor === 'bl' && placementOf('mana')!.anchor === 'br' && placementOf('hotbar')!.x === LAYOUTS.classic.hotbar!.x, 'kaputte Lagen verworfen: das Layout gilt');
  assert(placementOf('minimap')!.scale === SCALE.max && placementOf('minimap')!.x === 1, 'scale geklemmt, gute Felder bleiben');
  assert(!('ghost' in overridesNow()) && ui.hudOverrides.compact === undefined, 'unbekanntes Element und Layout ohne Objekt verworfen');

  localStorage.removeItem(STORAGE_KEY);
  ui = loadUi();
  applyLayout();
  console.log('OK hud-layout-editor');
}

const link = document.createElement('link');
link.rel = 'stylesheet';
link.href = new URL('hud-layout-editor.css', import.meta.url).href;   // neben dem Skript, nicht neben der Seite
link.onload = () => {
  const test = new URLSearchParams(location.search).has('selftest');
  if (test) { localStorage.removeItem(STORAGE_KEY); ui = loadUi(); }
  build();
  if (test) selftest();
};
document.head.appendChild(link);
