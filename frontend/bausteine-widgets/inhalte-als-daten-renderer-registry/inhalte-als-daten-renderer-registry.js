/*
 * Inhalte als Daten, kleine Fassung: `data-module` im HTML wählt die Init-Funktion
 *
 * Wozu:      Auf einer handgeschriebenen Seite sollen einzelne Bereiche Verhalten bekommen, ohne dass
 *            das Einstiegsskript jeden Bereich per ID kennt. Das HTML sagt, was es ist
 *            (data-module="counter"), eine Registry ordnet dem Namen eine Init-Funktion zu.
 *            Dasselbe Prinzip wie bei der Folien-Registry (.ts), nur dass die „Daten“ im Markup stehen.
 * Ablauf:    1. Registry: Objekt `name → init(element, options)`; init darf eine Aufräumfunktion liefern.
 *            2. mountModules() sucht alle [data-module], schlägt den Namen nach und ruft init.
 *            3. Einstellungen stehen als weitere data-Attribute am selben Element.
 *            4. Unbekannte Namen werden gemeldet und übersprungen, die Seite läuft weiter.
 * Herkunft:  eigenes Projekt (privat): js/main.js (Zeilen 1-11, [data-module] → init(el)); große Fassung: kevdev-engineering
 * Braucht:   nichts (Browser). Markup z. B.:
 *              <div data-module="counter" data-start="5"></div>
 *              <p data-module="clock"></p>
 * Starten:   <script src="inhalte-als-daten-renderer-registry.js"></script> am Ende der Seite.
 * Geprüft:   ja, am 2026-11-15 mit Playwright 1.63 (headless Chromium) und einer Testseite: beide
 *            Module starten, Klick zählt hoch, unbekannter Name stört nicht, ein Element wird nicht
 *            doppelt initialisiert, unmount stoppt den Timer.
 */

// ---------- Module: jedes kennt nur sein eigenes Element ----------

function counter(el, options) {
  let value = Number(options.start) || 0;
  const button = document.createElement('button');
  button.type = 'button';
  const draw = () => {
    button.textContent = `Zähler: ${value}`;
  };
  button.addEventListener('click', () => {
    value += 1;
    draw();
  });
  draw();
  el.append(button);
  return () => button.remove();
}

function clock(el) {
  const draw = () => {
    el.textContent = new Date().toLocaleTimeString('de-DE');
  };
  draw();
  const timer = setInterval(draw, 1000);
  return () => clearInterval(timer);
}

// ---------- Registry ----------

// Object.create(null): ohne Prototyp. Bei einem normalen {} wäre registry['constructor'] oder
// registry['toString'] eine geerbte Funktion und data-module="constructor" würde sie aufrufen.
const registry = Object.assign(Object.create(null), { counter, clock });

// Merkt, was schon initialisiert ist, samt Aufräumfunktion. WeakMap, damit entfernte Elemente
// nicht am Leben gehalten werden.
const mounted = new WeakMap();

function mountModules(root = document) {
  root.querySelectorAll('[data-module]').forEach((el) => {
    // Schutz gegen doppeltes Initialisieren, wenn mountModules nach dem Nachladen von Inhalt
    // noch einmal über denselben Baum läuft.
    if (mounted.has(el)) return;
    const name = el.dataset.module;
    const init = registry[name];
    if (typeof init !== 'function') {
      // Das Original übersprang unbekannte Namen stumm; ein Tippfehler im HTML blieb unbemerkt.
      console.warn(`data-module="${name}" ist nicht registriert`);
      return;
    }
    // el.dataset enthält alle data-Attribute als camelCase-Schlüssel, immer als Strings.
    mounted.set(el, init(el, el.dataset) ?? (() => {}));
  });
}

function unmountModules(root = document) {
  root.querySelectorAll('[data-module]').forEach((el) => {
    mounted.get(el)?.();
    mounted.delete(el);
  });
}

// Das Skript steht am Seitenende (oder trägt defer), das DOM ist also schon da.
mountModules();
