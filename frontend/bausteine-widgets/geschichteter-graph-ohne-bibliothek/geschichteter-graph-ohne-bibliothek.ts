/*
 * Geschichteter Graph ohne Bibliothek: Layout, ein DOM für Graph und Baum, Zoom/Pan zum Cursor
 *
 * Wozu:      Abhängigkeiten, Module oder Tabellen als gerichteten Graph zeigen, ohne dagre/ELK/D3.
 *            Für ein paar Dutzend Knoten reicht ein deterministisches Schichten-Layout in 60 Zeilen.
 *            Dasselbe Markup ist am Desktop ein Graph (Knoten absolut über einer SVG-Kantenebene)
 *            und am Handy ein eingerückter Baum. Ein Resize rendert nie neu, nur das CSS wechselt.
 *            Teil 2 (createPanZoom) ist für große Graphen: Zoom zum Mauszeiger, Ziehen, "Einpassen"
 *            und eine Minimap mit dem sichtbaren Ausschnitt.
 * Ablauf:    1. Rang = längster Pfad bis zu einem Knoten ohne ausgehende Kanten (Senken unten, jede
 *               Kante zeigt nach unten). Zyklen werden dort geschnitten, wo die Tiefensuche sie trifft.
 *            2. Schichten vom höchsten Rang abwärts; Knoten ganz ohne Kanten in eine eigene letzte
 *               Schicht, damit der verbundene Teil kompakt bleibt.
 *            3. Innerhalb einer Schicht nach dem Mittel der x-Positionen der Nachbarn darüber sortieren
 *               (Barycenter, ein Durchgang), Gleichstand nach Datenreihenfolge.
 *            4. Eine Schicht mit mehr als maxPerRow Knoten bricht in mehrere Zeilen um.
 *            5. Markup: SVG mit viewBox 0..100 × Zeilen, auf die Box gestreckt (non-scaling-stroke
 *               hält die Linien dünn); jeder Knoten ist ein <button aria-expanded> mit --x/--row/--depth.
 *               Gemessen wird nichts.
 *            6. Zoom: zoomAt(f, cx, cy) hält den Punkt unter dem Zeiger fest:
 *               x' = cx − (cx − x) · k'/k. fit() passt alles ein, zoomt aber nie über 1.1 hinaus.
 * Herkunft:  eigenes Projekt (privat): pages/me/graph.ts + graph.css (Layout, ein DOM für Graph und Baum);
 *            eigenes Projekt (privat): src/engineering/overlay.ts (Zoom/Pan zum Cursor, Minimap, Einpassen)
 * Braucht:   nichts. Gehört zu geschichteter-graph-ohne-bibliothek.css und .html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom geschichteter-graph-ohne-bibliothek.ts,
 *            dann die .html über einen lokalen Server öffnen (python3 -m http.server).
 * Geprüft:   ja, am 2026-12-02: tsc --strict; layout() mit node (Kette, Zyklus, lose Knoten, Umbruch);
 *            mit Playwright (headless Chromium): bei 1000 px stehen die Knoten in Schichten über den
 *            Kanten, bei 400 px als eingerückter Baum ohne SVG; Knopf öffnet/schließt die Details;
 *            Mausrad zoomt, der Punkt unter dem Zeiger bleibt stehen; "Einpassen" zeigt alles.
 */

// ── Daten ──────────────────────────────────────────────────────────────────────
export interface GraphNode {
  id: string;
  label: string;
  /** Zeilen, die unter dem Knoten aufklappen; ohne items ist der Knoten nur eine Beschriftung. */
  items?: string[];
}
export interface GraphEdge { from: string; to: string; weight?: number }
export interface GraphSpec {
  /** eindeutig auf der Seite (für Element-IDs) */
  id: string;
  label: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** höchstens so viele Knoten nebeneinander (Standard 5) */
  maxPerRow?: number;
}

// ── 1.–4. Layout ───────────────────────────────────────────────────────────────
/** Platz eines Knotens: Zeile (0 = oben), x in % der Breite, Schicht für die Baum-Einrückung. */
export interface Place { row: number; x: number; layer: number }

export function layout(spec: Pick<GraphSpec, "nodes" | "edges" | "maxPerRow">) {
  const ids = spec.nodes.map((n) => n.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  const into = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of spec.edges) {
    if (!index.has(e.from) || !index.has(e.to) || e.from === e.to) continue;
    out.get(e.from)!.push(e.to);
    into.get(e.to)!.push(e.from);
  }

  // 1. Längster Pfad zu einer Senke, memoisierte Tiefensuche. Ein Knoten, der gerade auf dem Stapel
  //    liegt, zählt als 0: So endet ein Zyklus, statt die Rekursion unendlich laufen zu lassen.
  const rank = new Map<string, number>();
  const onStack = new Set<string>();
  const rankOf = (id: string): number => {
    if (rank.has(id)) return rank.get(id)!;
    if (onStack.has(id)) return 0;
    onStack.add(id);
    let r = 0;
    for (const to of out.get(id)!) r = Math.max(r, rankOf(to) + 1);
    onStack.delete(id);
    rank.set(id, r);
    return r;
  };
  ids.forEach(rankOf);

  // 2. Schichten, oben = höchster Rang; die Unverbundenen zuletzt.
  const loose = ids.filter((id) => !out.get(id)!.length && !into.get(id)!.length);
  const wired = ids.filter((id) => !loose.includes(id));
  const top = Math.max(0, ...wired.map((id) => rank.get(id)!));
  const layers: string[][] = [];
  for (let r = top; r >= 0; r--) {
    const layer = wired.filter((id) => rank.get(id) === r);
    if (layer.length) layers.push(layer);
  }
  if (loose.length) layers.push(loose);

  // 3. + 4. Barycenter-Sortierung unter den Nachbarn darüber, dann Umbruch in Zeilen.
  const cols = Math.min(spec.maxPerRow ?? 5, Math.max(1, ...layers.map((l) => l.length)));
  const places = new Map<string, Place>();
  let row = 0;
  layers.forEach((layer, li) => {
    const bary = (id: string) => {
      const xs = into.get(id)!.map((p) => places.get(p)?.x).filter((x): x is number => x !== undefined);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 50;
    };
    const sorted = [...layer].sort((a, b) => bary(a) - bary(b) || index.get(a)! - index.get(b)!);
    for (let start = 0; start < sorted.length; start += cols) {
      const chunk = sorted.slice(start, start + cols);
      const offset = (cols - chunk.length) / 2; // kurze Zeile mittig im vollen Raster
      const depth = loose.length && li === layers.length - 1 ? 0 : li; // Lose zurück an den Stamm
      chunk.forEach((id, i) => places.set(id, { row, x: ((offset + i + 0.5) / cols) * 100, layer: depth }));
      row++;
    }
  });
  return { places, rows: row, cols };
}

// ── 5. Markup ──────────────────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function graphHtml(spec: GraphSpec): string {
  const { places, rows, cols } = layout(spec);
  const labels = new Map(spec.nodes.map((n) => [n.id, n.label]));
  const edges = spec.edges.filter((e) => places.has(e.from) && places.has(e.to) && e.from !== e.to);
  const maxW = Math.max(1, ...edges.map((e) => e.weight ?? 1));

  // Von Knotenmitte zu Knotenmitte (die deckenden Knöpfe verdecken die Enden), S-Kurve mit
  // senkrechten Tangenten. Dicke wächst mit der Wurzel des Gewichts.
  const paths = edges.map((e) => {
    const a = places.get(e.from)!, b = places.get(e.to)!;
    const y1 = a.row + 0.5, y2 = b.row + 0.5, ym = (y1 + y2) / 2;
    const w = maxW <= 1 ? 1.5 : 1.25 + 2.75 * Math.sqrt(((e.weight ?? 1) - 1) / (maxW - 1));
    return `<path class="graph-edge" d="M${a.x.toFixed(2)},${y1} C${a.x.toFixed(2)},${ym} ${b.x.toFixed(2)},${ym} ${b.x.toFixed(2)},${y2}" style="stroke-width:${w.toFixed(2)}px"/>`;
  });

  // Leserichtung (Zeile für Zeile, links nach rechts) = Tab-Reihenfolge = Baum-Reihenfolge.
  const ordered = [...spec.nodes].sort((a, b) => {
    const pa = places.get(a.id)!, pb = places.get(b.id)!;
    return pa.row - pb.row || pa.x - pb.x;
  });
  const nodes = ordered.map((n) => {
    const p = places.get(n.id)!;
    const detailId = `graph-${spec.id}-${n.id}`;
    // Kantenziele als Text: im Baum sichtbar, am Desktop nur für Screenreader.
    const targets = edges.filter((e) => e.from === n.id).map((e) => esc(labels.get(e.to)!));
    const to = targets.length ? `<span class="graph-to"><span aria-hidden="true">→ </span>nutzt: ${targets.join(", ")}</span>` : "";
    const head = n.items?.length
      ? `<button type="button" class="graph-btn" aria-expanded="false" aria-controls="${detailId}">${esc(n.label)}</button>`
      : `<span class="graph-btn">${esc(n.label)}</span>`;
    const detail = n.items?.length
      ? `<ul class="graph-detail" id="${detailId}" hidden>${n.items.map((i) => `<li><code>${esc(i)}</code></li>`).join("")}</ul>`
      : "";
    return `<li class="graph-node" data-id="${esc(n.id)}" style="--x:${p.x.toFixed(2)};--row:${p.row};--depth:${p.layer}">${head}${to}${detail}</li>`;
  });

  return `<figure class="graph" style="--rows:${rows};--cols:${cols}" role="group" aria-label="${esc(spec.label)}">
    <div class="graph-stage" aria-hidden="true">
      <svg class="graph-edges" viewBox="0 0 100 ${rows}" preserveAspectRatio="none" focusable="false">${paths.join("")}</svg>
    </div>
    <ul class="graph-nodes">${nodes.join("")}</ul>
  </figure>`;
}

/** Auf- und Zuklappen: ein Listener pro Figur, Enter/Leertaste und Fokus bringt der Button mit. */
export function mountGraph(host: HTMLElement, spec: GraphSpec) {
  host.innerHTML = graphHtml(spec);
  const figure = host.querySelector<HTMLElement>(":scope > .graph")!;
  figure.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button.graph-btn");
    if (!btn) return;
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    document.getElementById(btn.getAttribute("aria-controls")!)!.hidden = !open;
  });
}

// ── 6. Zoom/Pan für große Graphen ──────────────────────────────────────────────
export interface PanZoom {
  fit(): void;
  zoomAt(factor: number, cx: number, cy: number): void;
  readonly view: { k: number; x: number; y: number };
}

/**
 * canvas: der sichtbare Rahmen (overflow hidden); stage: der Inhalt in Pixeln (width × height),
 * transform-origin 0 0. mini (optional): ein <rect> in einer Übersichts-SVG mit
 * viewBox "0 0 width height", das den sichtbaren Ausschnitt zeigt.
 */
export function createPanZoom(canvas: HTMLElement, stage: HTMLElement, size: { width: number; height: number }, mini?: SVGRectElement): PanZoom {
  let view = { k: 1, x: 0, y: 0 };
  const MIN = 0.35, MAX = 2.5;

  const apply = () => {
    stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    if (!mini) return;
    // Der Ausschnitt in Graph-Koordinaten: Bildschirm-Ecke (0,0) zurückgerechnet.
    const r = canvas.getBoundingClientRect();
    mini.setAttribute("x", String(-view.x / view.k));
    mini.setAttribute("y", String(-view.y / view.k));
    mini.setAttribute("width", String(r.width / view.k));
    mini.setAttribute("height", String(r.height / view.k));
  };

  const pz: PanZoom = {
    get view() { return view; },
    // Immer alles zeigen; hineinzoomen ist die Entscheidung des Besuchers. Nie über 1.1 vergrößern,
    // sonst wirkt ein kleiner Graph aufgeblasen.
    fit() {
      const r = canvas.getBoundingClientRect();
      const k = Math.min(1.1, (r.width - 32) / size.width, (r.height - 16) / size.height);
      view = { k, x: (r.width - size.width * k) / 2, y: Math.max(8, (r.height - size.height * k) / 2) };
      apply();
    },
    // Der Punkt (cx, cy) im Rahmen bleibt beim Zoomen an derselben Stelle.
    zoomAt(factor, cx, cy) {
      const k = Math.min(MAX, Math.max(MIN, view.k * factor));
      view = { k, x: cx - ((cx - view.x) * k) / view.k, y: cy - ((cy - view.y) * k) / view.k };
      apply();
    },
  };

  // Ziehen: Pointer Capture, damit das Ziehen auch außerhalb des Rahmens weiterläuft.
  // Klicks auf Knöpfe im Graph starten kein Ziehen.
  let drag: { x: number; y: number; vx: number; vy: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    view = { ...view, x: drag.vx + e.clientX - drag.x, y: drag.vy + e.clientY - drag.y };
    apply();
  });
  const end = () => { drag = null; };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  // passive: false, sonst darf preventDefault das Seiten-Scrollen nicht verhindern.
  // exp(-deltaY · c): gleich große Radschritte zoomen um denselben Faktor, rein wie raus.
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    pz.zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  return pz;
}
