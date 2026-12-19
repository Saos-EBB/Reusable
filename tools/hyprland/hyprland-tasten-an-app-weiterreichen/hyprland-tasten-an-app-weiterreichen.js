/*
 * Hyprland-Tasten in der App empfangen: Datei mitlesen und im eigenen Mini-Fenstermanager ausführen
 *
 * Wozu:      Gegenstück zu hyprland-tasten-an-app-weiterreichen.lua. Der Fenstermanager hängt
 *            pro Tastendruck eine Zeile wie "focus left" an eine Datei. Die App (im Original
 *            Electron) liest neue Zeilen mit und wendet sie auf ihre eigenen Panes an, die sie
 *            wie Hyprlands Master-Layout anordnet: ein Master, daneben der Stapel.
 * Ablauf:    1. tail(): Dateigröße merken, den ORDNER beobachten, bei Änderung nur den neuen
 *               Teil lesen und zeilenweise melden.
 *            2. command(): Zeile in Name + Argumente teilen, Zustand ändern (Reihenfolge, Fokus,
 *               Einstellungen).
 *            3. layout(): aus Reihenfolge und Einstellungen die Rechtecke berechnen. Reine
 *               Funktion; das Zuweisen an DOM-Elemente ist ein eigener, kleiner Schritt.
 * Herkunft:  eigenes Projekt (privat): agent-tile/app/main.js (Funktionen watchFile und tail),
 *            agent-tile/app/wm.js (Layout und Befehle)
 * Braucht:   Node >= 18 (nur Standardbibliothek). Im Original läuft tail() im Electron-
 *            Hauptprozess und reicht die Zeile per IPC an das Fenster, wo der Layout-Teil lebt.
 * Starten:   node hyprland-tasten-an-app-weiterreichen.js
 * Geprüft:   ja, am 2026-11-16 mit `node hyprland-tasten-an-app-weiterreichen.js` (Node 22):
 *            Die Demo hängt Zeilen an eine Temp-Datei an und prüft Fokus und Rechtecke.
 *            Nicht geprüft: Electron-Fenster und echtes Hyprland.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

// --- 1. Angehängte Zeilen mitlesen ----------------------------------------------------------

function tail(file, onLine) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Am aktuellen Ende anfangen: Tastendrücke von gestern sind keine Befehle mehr.
  let offset = 0;
  try {
    offset = fs.statSync(file).size;
  } catch {
    /* Datei gibt es noch nicht: Der erste Tastendruck legt sie an. */
  }
  let rest = ''; // angefangene Zeile, falls ein Schreibvorgang mitten in der Zeile gesehen wird

  // Den Ordner beobachten, nicht die Datei: Ein Watch auf die Datei scheitert, solange sie
  // nicht existiert, und verliert sie, wenn jemand sie löscht oder per rename ersetzt.
  const watcher = fs.watch(path.dirname(file), (_type, name) => {
    if (name !== path.basename(file)) return;
    let text;
    try {
      const fd = fs.openSync(file, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        if (size < offset) offset = 0; // Datei wurde geleert oder ersetzt: von vorn
        const buffer = Buffer.alloc(size - offset);
        fs.readSync(fd, buffer, 0, buffer.length, offset);
        offset = size;
        text = rest + buffer.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return;
    }
    const lines = text.split('\n');
    rest = lines.pop(); // hinter dem letzten \n steht "" oder eine unfertige Zeile
    for (const line of lines) if (line) onLine(line);
  });
  return () => watcher.close();
}

// --- 2. + 3. Mini-Fenstermanager -------------------------------------------------------------

const GAP = 12;
const ORIENTATIONS = ['left', 'top', 'right', 'bottom']; // wo der Master liegt

function createWm(settings = {}) {
  const wm = {
    order: [], // Master zuerst, dann der Stapel (wie in Hyprland)
    focused: null,
    // Im Browser kommen die Einstellungen aus localStorage und werden nach jeder Änderung
    // zurückgeschrieben, damit die Aufteilung den Neustart überlebt:
    //   Object.assign(wm.settings, JSON.parse(localStorage.getItem('wm') || '{}'))
    settings: { mfact: 0.5, orientation: 'left', ...settings },

    add(id) {
      this.order.push(id); // neue Fenster ans Ende des Stapels
      this.focused ??= id;
    },

    // Rechtecke für eine Fläche { x, y, w, h }. Liefert Map id -> Rechteck.
    layout(area) {
      const boxes = new Map();
      const [master, ...stack] = this.order;
      if (!master) return boxes;
      if (!stack.length) return boxes.set(master, area);

      const { mfact, orientation } = this.settings;
      const sideBySide = orientation === 'left' || orientation === 'right';
      const total = (sideBySide ? area.w : area.h) - GAP;
      const masterSize = Math.round(total * mfact);
      const masterFirst = orientation === 'left' || orientation === 'top';
      const masterStart = masterFirst ? 0 : total - masterSize + GAP;
      const stackStart = masterFirst ? masterSize + GAP : 0;
      const along = (start, size) =>
        sideBySide ? { x: area.x + start, y: area.y, w: size, h: area.h } : { x: area.x, y: area.y + start, w: area.w, h: size };

      boxes.set(master, along(masterStart, masterSize));
      // Der Stapel teilt seinen Streifen quer zur Master-Richtung gleichmäßig auf.
      const strip = along(stackStart, total - masterSize);
      const part = ((sideBySide ? strip.h : strip.w) - GAP * (stack.length - 1)) / stack.length;
      stack.forEach((id, i) => {
        const offset = i * (part + GAP);
        boxes.set(id, sideBySide ? { ...strip, y: strip.y + offset, h: part } : { ...strip, x: strip.x + offset, w: part });
      });
      return boxes;
    },

    // Nächstes Fenster in einer Richtung, gemessen an den Mittelpunkten. Abweichung quer zur
    // Richtung zählt doppelt, damit "rechts" das Fenster auf gleicher Höhe gewinnt.
    neighbor(id, direction, area) {
      const boxes = this.layout(area);
      const from = boxes.get(id);
      if (!from) return null;
      const center = (b) => [b.x + b.w / 2, b.y + b.h / 2];
      const [fx, fy] = center(from);
      let best = null;
      let bestScore = Infinity;
      for (const [other, box] of boxes) {
        if (other === id) continue;
        const [x, y] = center(box);
        const forward = { left: fx - x, right: x - fx, up: fy - y, down: y - fy }[direction];
        if (!(forward > 0)) continue;
        const across = direction === 'left' || direction === 'right' ? Math.abs(y - fy) : Math.abs(x - fx);
        const score = forward + 2 * across;
        if (score < bestScore) [best, bestScore] = [other, score];
      }
      return best;
    },

    // Eine Zeile aus der Datei. Unbekanntes wird ignoriert: Die Lua-Seite darf schon Tasten
    // kennen, die diese App-Version noch nicht versteht.
    command(line, area) {
      const [name, ...args] = line.trim().split(/\s+/);
      const s = this.settings;
      const i = this.order.indexOf(this.focused);
      switch (name) {
        case 'focus': {
          const next = this.neighbor(this.focused, args[0], area);
          if (next) this.focused = next;
          return;
        }
        case 'cyclenext':
          if (this.order.length) this.focused = this.order[(i + 1) % this.order.length];
          return;
        case 'swapwithmaster': {
          if (this.order.length < 2 || i < 0) return;
          const j = i === 0 ? 1 : 0; // der Master selbst tauscht mit dem ersten im Stapel
          [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
          this.focused = this.order[0];
          return;
        }
        case 'orientationnext':
          s.orientation = ORIENTATIONS[(ORIENTATIONS.indexOf(s.orientation) + 1) % ORIENTATIONS.length];
          return;
        case 'resize': {
          // "resize dx dy" verschiebt die Grenze Master/Stapel; im Stapel wirkt es umgekehrt.
          const sideBySide = s.orientation === 'left' || s.orientation === 'right';
          const delta = Number(sideBySide ? args[0] : args[1]) / (sideBySide ? area.w : area.h);
          if (!Number.isFinite(delta)) return;
          s.mfact = Math.min(0.9, Math.max(0.1, s.mfact + (i === 0 ? delta : -delta)));
          return;
        }
        default:
      }
    },
  };
  return wm;
}

// Im Browser schließt sich der Kreis so (root = Container, panes = Map id -> Element):
//   const apply = () => {
//     const area = { x: 0, y: 0, w: root.clientWidth, h: root.clientHeight };
//     for (const [id, b] of wm.layout(area))
//       Object.assign(panes.get(id).style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' });
//   };
//   new ResizeObserver(apply).observe(root);   // Fenstergröße ändert sich -> neu anordnen
//   onCommandLine((line) => { wm.command(line, area); apply(); });
// Die Panes sind dafür `position: absolute` in einem `position: relative`-Container.

// --- Demo -----------------------------------------------------------------------------------

async function demo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-demo-'));
  const file = path.join(dir, 'cache', 'wm');
  const area = { x: 0, y: 0, w: 1012, h: 600 };
  const wm = createWm();
  for (const id of ['web', 'term1', 'term2']) wm.add(id);

  // Layout: Master links halb, Stapel rechts in zwei Hälften
  assert.deepEqual(wm.layout(area).get('web'), { x: 0, y: 0, w: 500, h: 600 });
  assert.deepEqual(wm.layout(area).get('term2'), { x: 512, y: 306, w: 500, h: 294 });

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'cyclenext\n'); // alte Zeile vor dem Start: darf NICHT ausgeführt werden
  const seen = [];
  const stop = tail(file, (line) => {
    seen.push(line);
    wm.command(line, area);
  });
  const append = async (text) => {
    fs.appendFileSync(file, text); // dasselbe macht die Lua-Seite mit io.open(file, "a")
    await new Promise((resolve) => setTimeout(resolve, 150));
  };

  try {
    await append('focus right\n');
    assert.equal(wm.focused, 'term1', 'rechts vom Master liegt das obere Stapelfenster');
    await append('focus down\nswapwith'); // zweite Zeile ist noch unfertig
    assert.equal(wm.focused, 'term2');
    assert.deepEqual(seen, ['focus right', 'focus down']);
    await append('master\nunbekannt 1 2\n');
    assert.deepEqual(wm.order, ['term2', 'term1', 'web']);
    assert.equal(wm.focused, 'term2');
    await append('resize 101 0\norientationnext\n');
    assert.equal(wm.settings.orientation, 'top');
    assert.ok(Math.abs(wm.settings.mfact - 0.6) < 0.01);
    assert.deepEqual(wm.layout(area).get('term2'), { x: 0, y: 0, w: 1012, h: Math.round(588 * wm.settings.mfact) });

    fs.writeFileSync(file, ''); // App oder Nutzer leert die Datei
    await append('cyclenext\n');
    assert.equal(wm.focused, 'term1', 'nach dem Leeren wird von vorn gelesen');
    console.log('ok:', seen.length, 'Zeilen empfangen');
  } finally {
    stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

demo().catch((error) => {
  console.error(error);
  process.exit(1);
});
