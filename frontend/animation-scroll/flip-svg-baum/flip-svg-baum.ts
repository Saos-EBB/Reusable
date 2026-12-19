/*
FLIP für einen SVG-Baum: neu zeichnen, dann jeden Knoten vom alten Platz gleiten lassen, Geister für Entferntes

Wozu:      Ein Baum (Stammbaum, Ordner, Lebenslauf-Zweige) wird bei jedem Auf- und Zuklappen komplett neu
           als SVG gezeichnet; das ist einfach und robust. Damit es trotzdem nicht springt, spielt FLIP
           den Wechsel: First (alte Positionen merken), Last (neu zeichnen), Invert (jeden Knoten per
           transform an seinen alten Platz schieben), Play (zum neuen Platz animieren).
Ablauf:    1. `Frame`: Lage der Zeichnung auf dem Schirm (left, top, Maßstab k) plus Knotenpositionen in
              SVG-Einheiten. So lässt sich jede Position zwischen alter und neuer Zeichnung umrechnen,
              auch wenn sich die Größe des SVG ändert.
           2. Knoten, die es vorher gab: vom alten Bildschirmpunkt zum neuen gleiten.
              Neue Knoten: wachsen aus dem nächsten Vorfahren heraus, der schon da war (scale 0.3, opacity 0).
           3. Kanten: bewegen sich beide Enden gleich, gleitet die Kante mit; sonst blendet sie spät ein
              (fill: backwards, damit sie während der Verzögerung unsichtbar ist).
           4. Entfernte Knoten: das alte Element wird als "Geist" in die neue Zeichnung umgehängt (unter
              die echten Knoten, ohne tabindex/role/aria) und läuft in den bleibenden Vorfahren zurück.
              Erst nach `finished` aus dem DOM, fill: forwards verhindert ein Aufblitzen dazwischen.
           5. Nur transform und opacity (Web Animations API, Compositor). transformOrigin je Knoten auf
              seinen Mittelpunkt, sonst skaliert er um die Ecke des SVG.
           6. Zweiter Klick während eines Wechsels: alle laufenden Animationen cancel(), Geister weg,
              der neue Wechsel startet vom aktuellen Bild.
Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/grow.ts (frameOf, switchTree)
Braucht:   nichts (Browser mit Web Animations API)
Starten:   npx tsc --target es2022 --module es2022 flip-svg-baum.ts
           HTML daneben mit <script type="module" src="flip-svg-baum.js"></script>, im Browser öffnen.
           Klick auf einen Knoten klappt seine Kinder auf oder zu.
Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless): Aufklappen animiert alle
           verschobenen und neuen Knoten, ein Klick mitten im Wechsel bricht ihn sauber ab, Zuklappen erzeugt
           zwei Geister, die nach dem Ende aus dem DOM verschwinden; keine Konsolenfehler
*/

export type Pos = { x: number; y: number; r: number; parent: string | null };
export interface Frame { svg: SVGSVGElement; left: number; top: number; k: number; pos: Map<string, Pos> }

const DUR = 450;
const EASE = "cubic-bezier(.2,.7,.2,1)";

/** Lage einer gezeichneten (und gelayouteten) Zeichnung messen. */
export function frameOf(svg: SVGSVGElement, pos: Map<string, Pos>): Frame {
  const r = svg.getBoundingClientRect();
  const vbw = svg.viewBox.baseVal.width || r.width;
  return { svg, left: r.left, top: r.top, k: r.width / vbw, pos };
}

let running: Animation[] = [];
let ghosts: SVGGElement | null = null;

export function switchTree(old: Frame, now: Frame) {
  for (const a of running) a.cancel(); // Wechsel im Wechsel: der alte endet, wo er ist
  running = [];
  ghosts?.remove();
  ghosts = null;

  type P = { x: number; y: number };
  const screen = (f: Frame, p: P) => ({ x: f.left + f.k * p.x, y: f.top + f.k * p.y });
  // Versatz in Einheiten der NEUEN Zeichnung, der etwas bei u gezeichnetes am Bildschirmpunkt s zeigt
  const offset = (s: P, u: P) => { const at = screen(now, u); return { x: (s.x - at.x) / now.k, y: (s.y - at.y) / now.k }; };
  const tr = (d: P, scale = 1) => `translate(${d.x.toFixed(1)}px, ${d.y.toFixed(1)}px)${scale !== 1 ? ` scale(${scale})` : ""}`;
  const still = (d: P) => Math.abs(d.x) < 0.5 && Math.abs(d.y) < 0.5;
  const ancestor = (id: string, from: Frame, inF: Frame) => {
    let p = from.pos.get(id)?.parent ?? null;
    while (p && !inF.pos.has(p)) p = from.pos.get(p)?.parent ?? null;
    return p;
  };
  const play = (el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions = {}) =>
    running.push(el.animate(frames, { duration: DUR, easing: EASE, ...opts }));

  // Knoten der neuen Zeichnung
  const start = new Map<string, P>();
  for (const g of now.svg.querySelectorAll<SVGGElement>(".node")) {
    const id = g.dataset.id!;
    const p = now.pos.get(id)!;
    const was = old.pos.get(id);
    if (was) {
      const d = offset(screen(old, was), p);
      start.set(id, d);
      if (!still(d)) play(g, [{ transform: tr(d) }, { transform: "none" }]);
    } else {
      const anc = ancestor(id, now, old);
      const d = anc ? offset(screen(old, old.pos.get(anc)!), p) : { x: 0, y: 0 };
      start.set(id, d);
      g.style.transformOrigin = `${p.x}px ${p.y}px`;
      play(g, [{ transform: tr(d, 0.3), opacity: 0 }, { transform: "none", opacity: 1 }]);
    }
  }

  // Kanten
  for (const el of now.svg.querySelectorAll<SVGElement>(".edge")) {
    const id = el.dataset.to!;
    const parent = now.pos.get(id)?.parent;
    const dc = start.get(id), dp = parent ? start.get(parent) : undefined;
    const sameShift = old.pos.has(id) && dc && dp && Math.abs(dc.x - dp.x) < 0.5 && Math.abs(dc.y - dp.y) < 0.5;
    if (sameShift) { if (!still(dc)) play(el, [{ transform: tr(dc) }, { transform: "none" }]); }
    else play(el, [{ opacity: 0 }, { opacity: 1 }], { delay: DUR * 0.45, duration: DUR * 0.55, easing: "ease-in", fill: "backwards" });
  }

  // Entferntes: Geister
  const gone = [...old.pos.keys()].filter((id) => !now.pos.has(id));
  if (!gone.length) return;
  const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  layer.setAttribute("aria-hidden", "true");
  now.svg.querySelector(".nodes")?.before(layer);
  ghosts = layer;
  const fading: Animation[] = [];
  for (const id of gone) {
    const g = old.svg.querySelector<SVGGElement>(`.node[data-id="${CSS.escape(id)}"]`);
    if (!g) continue;
    const u = old.pos.get(id)!;
    const d0 = offset(screen(old, u), u);
    const anc = ancestor(id, old, now);
    const d1 = anc ? offset(screen(now, now.pos.get(anc)!), u) : d0;
    g.setAttribute("class", "ghost"); // kein Knoten mehr: nicht fokussierbar, nicht auffindbar
    for (const a of ["tabindex", "role", "aria-label", "aria-expanded", "data-id"]) g.removeAttribute(a);
    g.style.transformOrigin = `${u.x}px ${u.y}px`;
    layer.append(g);
    fading.push(g.animate([{ transform: tr(d0) }, { transform: tr(d1, 0.3), opacity: 0 }], { duration: DUR, easing: EASE, fill: "forwards" }));
  }
  running.push(...fading);
  Promise.all(fading.map((a) => a.finished)).then(
    () => { layer.remove(); if (ghosts === layer) ghosts = null; },
    () => {}, // vom nächsten Wechsel abgebrochen, der hat die Ebene schon entfernt
  );
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  type T = { id: string; kids?: T[] };
  const TREE: T = { id: "Wurzel", kids: [
    { id: "A", kids: [{ id: "A1" }, { id: "A2", kids: [{ id: "A2a" }, { id: "A2b" }] }] },
    { id: "B", kids: [{ id: "B1" }, { id: "B2" }, { id: "B3" }] },
    { id: "C" },
  ] };
  const open = new Set(["Wurzel"]);

  // Layout: Blätter bekommen fortlaufende x, Eltern die Mitte ihrer Kinder, y nach Tiefe.
  function layout() {
    const pos = new Map<string, Pos>();
    let leaf = 0;
    const walk = (n: T, depth: number, parent: string | null): number => {
      const kids = open.has(n.id) ? n.kids ?? [] : [];
      const xs = kids.map((k) => walk(k, depth + 1, n.id));
      const x = xs.length ? (xs[0]! + xs[xs.length - 1]!) / 2 : 40 + 70 * leaf++;
      pos.set(n.id, { x, y: 40 + depth * 80, r: 18, parent });
      return x;
    };
    walk(TREE, 0, null);
    return { pos, width: 40 + 70 * leaf };
  }

  const host = document.createElement("div");
  document.body.style.cssText = "margin:2rem;font:13px system-ui";
  document.body.append(host);
  let frame: Frame | null = null;

  function draw() {
    const { pos, width } = layout();
    const h = 40 + 4 * 80;
    const edges = [...pos].filter(([, p]) => p.parent).map(([id, p]) => {
      const q = pos.get(p.parent!)!;
      return `<line class="edge" data-to="${id}" x1="${q.x}" y1="${q.y}" x2="${p.x}" y2="${p.y}" stroke="#999"/>`;
    }).join("");
    const nodes = [...pos].map(([id, p]) => {
      const n = find(TREE, id)!;
      const canOpen = !!n.kids?.length;
      return `<g class="node" data-id="${id}" tabindex="0" role="button" aria-label="${id}"${canOpen ? ` aria-expanded="${open.has(id)}"` : ""} style="cursor:pointer">
        <circle cx="${p.x}" cy="${p.y}" r="${p.r}" fill="${canOpen ? "#e8501c" : "#3a4a5a"}"/>
        <text x="${p.x}" y="${p.y + 4}" text-anchor="middle" fill="#fff">${id}</text></g>`;
    }).join("");
    host.innerHTML = `<svg viewBox="0 0 ${width} ${h}" width="${width}" style="max-width:100%;overflow:visible">
      <g class="edges">${edges}</g><g class="nodes">${nodes}</g></svg>`;
    return frameOf(host.querySelector("svg")!, pos);
  }
  const find = (n: T, id: string): T | null => n.id === id ? n : (n.kids ?? []).map((k) => find(k, id)).find(Boolean) ?? null;

  function toggle(id: string) {
    if (open.has(id)) open.delete(id); else open.add(id);
    // Das alte SVG bleibt als Element erhalten (für die Geister), auch wenn innerHTML es aus dem DOM nimmt.
    const old = frame!;
    frame = draw();
    switchTree(old, frame);
  }
  const activate = (e: Event) => {
    const g = (e.target as Element).closest<SVGGElement>(".node");
    if (g?.dataset.id && find(TREE, g.dataset.id)?.kids) toggle(g.dataset.id);
  };
  host.addEventListener("click", activate);
  host.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(e); } });
  frame = draw();
  Object.assign(window, { flipDemo: { toggle, running: () => running.length } });
}
