/*
 * Diagramme als reines SVG ohne Bibliothek: Fläche/Linie, gestapelte Säulen, Funnel, Heatmap, Sparkline
 *
 * Wozu:      Für ein paar Auswertungs-Diagramme lohnt keine Chart-Bibliothek (Größe, Optik passt nie
 *            ganz). SVG-Text lässt sich direkt aus den Zahlen erzeugen. Die Breite kommt vom Container,
 *            die Farben aus CSS-Variablen, und jede Karte kann auf eine Tabelle umschalten.
 * Ablauf:    1. Reine Funktionen rechnen: runde Achsenwerte (niceTicks), Skala der Heatmap (heatDomain).
 *            2. Je Diagrammart baut eine Funktion (Breite, Daten) → SVG-Text. Kein DOM nötig.
 *            3. mountChart() misst die Breite des Containers per ResizeObserver und zeichnet neu.
 *            4. Hover-Ziele tragen ihren Tooltip-Text als data-Attribut; ein Listener je Karte zeigt ihn.
 *            5. Ein Knopf je Karte tauscht Diagramm gegen Tabelle mit denselben Zahlen.
 * Herkunft:  YourBrand: frontend/components/analytics/charts.tsx, frontend/app/globals.css (--viz-*)
 * Braucht:   nichts. Geprüft mit Node 22 und TypeScript 6. Gehört zu svg-diagramme-ohne-bibliothek.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 svg-diagramme-ohne-bibliothek.ts
 *            (erzeugt die .js neben der HTML-Datei), dann `python3 -m http.server` und
 *            http://localhost:8000/svg-diagramme-ohne-bibliothek.html öffnen.
 *            Nur die Rechenfunktionen: node svg-diagramme-ohne-bibliothek.ts
 * Geprüft:   ja, am 2026-11-15 mit `node svg-diagramme-ohne-bibliothek.ts`, `tsc --noEmit --strict` und,
 *            übersetzt, mit Playwright 1.63 (headless Chromium): alle fünf Diagramme gezeichnet, Breite
 *            folgt dem Fenster, Tooltip beim Überfahren, Umschalter zeigt die Tabelle, keine Konsolenfehler.
 */

// ---------- 1. Rechnen ----------

/**
 * „Saubere“ Achsenwerte: 0 und zwei bis vier runde Schritte bis mindestens max.
 * Aus max = 87 wird [0, 50, 100], nicht [0, 29, 58, 87].
 */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1]; // leere Daten: trotzdem eine Achse, und später keine Division durch 0
  const raw = max / 3;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const ticks = [0];
  // toFixed gegen Rundungsrauschen (0.1 + 0.2), sonst steht 0.30000000000000004 an der Achse.
  while (ticks[ticks.length - 1]! < max) ticks.push(+(ticks[ticks.length - 1]! + step).toFixed(6));
  return ticks;
}

/**
 * Wertebereich für die Farbskala einer Heatmap: kleinster Wert > 0 bis zum 95. Perzentil.
 * Mit dem echten Maximum färbt ein einziger Ausreißer alle anderen Zellen fast gleich blass.
 * Alles über dem 95. Perzentil bekommt einfach die volle Farbe.
 */
export function heatDomain(values: number[]): { min: number; max: number } {
  const nonZero = values.filter((v) => v > 0).sort((a, b) => a - b);
  const max = Math.max(nonZero[Math.floor((nonZero.length - 1) * 0.95)] ?? 1, 1);
  return { min: Math.min(nonZero[0] ?? max, max), max };
}

/** Anteil 0..1 eines Werts im Bereich, nach oben gedeckelt. */
export function heatShare(value: number, { min, max }: { min: number; max: number }): number {
  return max > min ? Math.min(Math.max((value - min) / (max - min), 0), 1) : 1;
}

const esc = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (n: number): string => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });

// ---------- 2. SVG bauen ----------

// Rand um die Zeichenfläche: links Platz für Achsenzahlen, unten für Beschriftung.
const M = { top: 12, right: 12, bottom: 24, left: 40 };
const HEIGHT = 200;

// Farben stehen nie im Skript, nur als var(--…). So wechseln dunkel/hell ohne Neuzeichnen, und Text
// bekommt per CSS-Klasse immer die Textfarbe, nie eine Datenfarbe (die wäre auf dem Grund oft zu schwach).
const ACCENT = 'var(--viz-1)';

function axes(width: number, ticks: number[], y: (v: number) => string, labels: string[], x: (i: number) => number): string {
  const grid = ticks
    .map((t) => `<line class="grid" x1="${M.left}" x2="${width - M.right}" y1="${y(t)}" y2="${y(t)}"/>` +
      `<text class="axis" x="${M.left - 6}" y="${y(t)}" dy="0.32em" text-anchor="end">${fmt(t)}</text>`)
    .join('');
  // Nur so viele Beschriftungen, wie nebeneinander passen (etwa 64 px je Beschriftung). Die äußeren
  // bündig am Rand ausrichten (start/end statt middle), sonst ragen sie über die Zeichenfläche hinaus.
  const every = Math.ceil(labels.length / Math.max(Math.floor((width - M.left - M.right) / 64), 1));
  const xLabels = labels
    .map((label, i) => {
      if (i % every !== 0) return '';
      const anchor = i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle';
      const at = i === 0 ? M.left : i === labels.length - 1 ? width - M.right : x(i);
      return `<text class="axis" x="${at.toFixed(1)}" y="${HEIGHT - 6}" text-anchor="${anchor}">${esc(label)}</text>`;
    })
    .join('');
  return grid + xLabels;
}

// Unsichtbare Spalte je Datenpunkt als Hover-Ziel. Viel leichter zu treffen als die 2 px dünne Linie.
function hitSlot(i: number, left: number, slotWidth: number, tipX: number, tipY: string, title: string, lines: string[], mark = ''): string {
  return `<g class="slot">${mark}<rect class="hit" x="${left.toFixed(1)}" y="${M.top}" width="${slotWidth.toFixed(1)}" ` +
    `height="${HEIGHT - M.top - M.bottom}" data-tip="${esc([title, ...lines].join('\n'))}" data-x="${tipX.toFixed(0)}" data-y="${tipY}" data-i="${i}"/></g>`;
}

export function areaChart(width: number, values: number[], labels: string[], seriesLabel: string): string {
  const n = values.length;
  if (n === 0) return '';
  const ticks = niceTicks(Math.max(...values));
  const top = ticks[ticks.length - 1]!;
  const plotW = Math.max(width - M.left - M.right, 1);
  const plotH = HEIGHT - M.top - M.bottom;
  const x = (i: number): number => M.left + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2); // ein Punkt: mittig
  const y = (v: number): string => (M.top + plotH - (v / top) * plotH).toFixed(1);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v)}`).join('');
  // Fläche = dieselbe Linie, unten über die Nulllinie geschlossen.
  const area = `${line}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
  const slot = plotW / Math.max(n - 1, 1);
  const slots = values
    .map((v, i) => {
      // Hilfslinie und Punkt liegen in der Spalte und werden per CSS (:hover) sichtbar: kein Zustand im Skript.
      const mark = `<line class="guide" x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${M.top}" y2="${M.top + plotH}"/>` +
        `<circle class="dot" cx="${x(i).toFixed(1)}" cy="${y(v)}" r="4.5" fill="${ACCENT}"/>`;
      return hitSlot(i, x(i) - slot / 2, slot, x(i), y(v), labels[i] ?? '', [`${seriesLabel}: ${fmt(v)}`], mark);
    })
    .join('');
  return `<svg width="${width}" height="${HEIGHT}" role="img" aria-label="${esc(seriesLabel)}">` +
    axes(width, ticks, y, labels, x) +
    `<path d="${area}" fill="${ACCENT}" opacity="0.12"/>` +
    `<path d="${line}" fill="none" stroke="${ACCENT}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` +
    // Endpunkt mit Rand in Flächenfarbe: hebt sich von der eigenen Linie ab.
    `<circle class="dot end" cx="${x(n - 1).toFixed(1)}" cy="${y(values[n - 1]!)}" r="4.5" fill="${ACCENT}"/>` +
    slots + '</svg>';
}

export interface Series {
  label: string;
  color: string;
  values: number[];
}

export function columnChart(width: number, series: Series[], labels: string[]): string {
  const n = labels.length;
  if (n === 0) return '';
  const totals = labels.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const ticks = niceTicks(Math.max(...totals)); // Achse nach der SUMME, weil gestapelt wird
  const top = ticks[ticks.length - 1]!;
  const plotW = Math.max(width - M.left - M.right, 1);
  const plotH = HEIGHT - M.top - M.bottom;
  const slot = plotW / n;
  const barW = Math.max(Math.min(slot - 2, 24), 1); // nie breiter als 24 px, auch bei wenigen Werten
  const x = (i: number): number => M.left + slot * i + slot / 2;
  const yPx = (v: number): number => M.top + plotH - (v / top) * plotH;
  const GAP = barW >= 6 ? 2 : 0; // 2 px Lücke zwischen gestapelten Segmenten statt einer Trennlinie

  const columns = labels
    .map((label, i) => {
      let base = 0;
      const visible = series.filter((s) => (s.values[i] ?? 0) > 0);
      const bars = visible
        .map((s, k) => {
          const v = s.values[i]!;
          const y0 = yPx(base);
          const y1 = yPx(base + v);
          base += v;
          const isTop = k === visible.length - 1;
          const h = Math.max(y0 - y1 - (k > 0 ? GAP : 0), 0.5);
          // Nur das oberste Segment bekommt runde Ecken, und nur oben: unten steht die Säule auf der
          // Achse. <rect rx> rundet alle vier Ecken, darum ein Pfad.
          const r = isTop ? Math.min(4, barW / 2, h) : 0;
          const bx = x(i) - barW / 2;
          const by = y0 - (k > 0 ? GAP : 0) - h;
          const d = `M${bx.toFixed(1)},${(by + h).toFixed(1)}V${(by + r).toFixed(1)}Q${bx.toFixed(1)},${by.toFixed(1)} ${(bx + r).toFixed(1)},${by.toFixed(1)}` +
            `H${(bx + barW - r).toFixed(1)}Q${(bx + barW).toFixed(1)},${by.toFixed(1)} ${(bx + barW).toFixed(1)},${(by + r).toFixed(1)}V${(by + h).toFixed(1)}Z`;
          return `<path class="bar" d="${d}" fill="${s.color}"/>`;
        })
        .join('');
      const lines = [...series.map((s) => `${s.label}: ${fmt(s.values[i] ?? 0)}`), ...(series.length > 1 ? [`Gesamt: ${fmt(totals[i]!)}`] : [])];
      return hitSlot(i, M.left + slot * i, slot, x(i), yPx(totals[i]!).toFixed(1), label, lines, bars);
    })
    .join('');
  return `<svg class="columns" width="${width}" height="${HEIGHT}" role="img" aria-label="${esc(series.map((s) => s.label).join(', '))}">` +
    axes(width, ticks, (v) => yPx(v).toFixed(1), labels, x) + columns + '</svg>';
}

/** Raster Zeilen × 24 Stunden. */
export function heatmap(width: number, grid: number[][], rowLabels: string[]): string {
  const LABEL_W = 28;
  const cols = grid[0]?.length ?? 0;
  if (cols === 0) return '';
  const cell = Math.max(Math.min((width - LABEL_W) / cols, 22), 6);
  const height = cell * grid.length + 18;
  const domain = heatDomain(grid.flat());
  // Null ist „nichts“, nicht „wenig“: eigene neutrale Farbe. Werte > 0 beginnen bei 12 % Deckung,
  // damit auch der kleinste Wert sichtbar von 0 abweicht.
  const shade = (v: number): string =>
    v === 0 ? 'var(--viz-empty)' : `color-mix(in oklab, ${ACCENT} ${Math.round(12 + 88 * heatShare(v, domain))}%, var(--viz-empty))`;
  const cells = grid
    .map((row, r) =>
      `<text class="axis" x="0" y="${(r * cell + cell / 2).toFixed(1)}" dy="0.32em">${esc(rowLabels[r] ?? '')}</text>` +
      row
        .map((v, h) =>
          `<rect class="hit cell" x="${(LABEL_W + h * cell + 1).toFixed(1)}" y="${(r * cell + 1).toFixed(1)}" width="${(cell - 2).toFixed(1)}" height="${(cell - 2).toFixed(1)}" ` +
          `rx="${Math.min(3, cell / 4).toFixed(1)}" style="fill:${shade(v)}" data-x="${(LABEL_W + h * cell).toFixed(0)}" data-y="${(r * cell).toFixed(0)}" ` +
          `data-tip="${esc(`${rowLabels[r] ?? ''}, ${String(h).padStart(2, '0')}:00\n${fmt(v)} Aufrufe`)}"/>`)
        .join(''))
    .join('');
  const hours = [0, 6, 12, 18, 23]
    .filter((h) => h < cols)
    .map((h) => `<text class="axis" x="${(LABEL_W + h * cell + cell / 2).toFixed(1)}" y="${(grid.length * cell + 13).toFixed(1)}" text-anchor="middle">${String(h).padStart(2, '0')}</text>`)
    .join('');
  return `<svg width="${width}" height="${height.toFixed(0)}" role="img" aria-label="Aufrufe nach Wochentag und Stunde">${cells}${hours}</svg>`;
}

/** Kleine Verlaufslinie ohne Achsen, feste Größe, rein dekorativ (aria-hidden): die Zahl steht daneben. */
export function sparkline(values: number[]): string {
  const W = 72, H = 28, P = 3;
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => [P + (i / (values.length - 1)) * (W - 2 * P), H - P - (v / max) * (H - 2 * P)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const [lx, ly] = pts[pts.length - 1]!;
  return `<svg width="${W}" height="${H}" aria-hidden="true"><path d="${d}L${lx.toFixed(1)},${H - P}L${P},${H - P}Z" fill="${ACCENT}" opacity="0.12"/>` +
    `<path d="${d}" fill="none" stroke="${ACCENT}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>` +
    `<circle class="dot end" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3" fill="${ACCENT}"/></svg>`;
}

/** Funnel braucht kein SVG: Balken sind divs mit Breite in Prozent, die Zahlen stehen als Text daneben. */
export function funnel(stages: { label: string; count: number }[]): string {
  const first = Math.max(stages[0]?.count ?? 0, 1);
  return '<ol class="funnel">' + stages
    .map((s, i) => {
      const previous = i ? stages[i - 1]!.count : s.count;
      const step = previous > 0 ? Math.round((s.count / previous) * 100) : 0;
      // Stufen sind eine Reihenfolge, keine Kategorien: EINE Farbe, nach unten kräftiger.
      const strength = Math.round(45 + (55 * i) / Math.max(stages.length - 1, 1));
      // Mindestbreite 1,5 %, damit eine sehr kleine Stufe nicht wie 0 aussieht.
      const widthPct = Math.max((s.count / first) * 100, s.count > 0 ? 1.5 : 0).toFixed(1);
      return `<li><div class="funnel-row"><span>${esc(s.label)}</span><b>${fmt(s.count)}</b>` +
        `<span>${i === 0 ? '100 % gesamt' : `${step} % der Vorstufe`}</span></div>` +
        `<div class="funnel-track"><div style="width:${widthPct}%;background:color-mix(in oklab, ${ACCENT} ${strength}%, var(--viz-empty))"></div></div></li>`;
    })
    .join('') + '</ol>';
}

export function dataTable(head: string[], rows: (string | number)[][]): string {
  return `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map((r) => `<tr>${r.map((c) => `<td>${typeof c === 'number' ? fmt(c) : esc(c)}</td>`).join('')}</tr>`).join('') +
    '</tbody></table></div>';
}

// ---------- 3. bis 5. Im Browser: Breite messen, Tooltip, Tabellen-Umschalter ----------

interface CardSpec {
  draw(width: number): string;
  table?: { head: string[]; rows: (string | number)[][] };
}

function mountChart(card: HTMLElement, spec: CardSpec): void {
  const plot = card.querySelector<HTMLElement>('.plot')!;
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  let asTable = false;
  let width = 0;

  function render(): void {
    plot.innerHTML = asTable && spec.table ? dataTable(spec.table.head, spec.table.rows) : width > 0 ? spec.draw(width) : '';
    plot.append(tip); // innerHTML hat ihn entfernt
    tip.hidden = true;
  }

  // Das SVG bekommt feste Pixelmaße statt viewBox + 100 %: mit viewBox würden Schrift und Linien
  // mitskalieren (auf dem Handy winzig, am großen Schirm fett). Also Breite messen und neu zeichnen.
  new ResizeObserver(([entry]) => {
    const next = Math.floor(entry!.contentRect.width);
    if (next === width) return; // die Höhe ändert sich durchs Zeichnen; ohne Vergleich Endlosschleife
    width = next;
    render();
  }).observe(plot);

  // Ein Listener je Karte (Delegation) statt einer je Säule/Zelle.
  plot.addEventListener('pointerover', (event) => {
    const target = (event.target as Element).closest<SVGElement>('[data-tip]');
    if (!target) {
      tip.hidden = true;
      return;
    }
    const [title, ...lines] = target.dataset.tip!.split('\n');
    tip.replaceChildren(Object.assign(document.createElement('small'), { textContent: title }),
      ...lines.map((line) => Object.assign(document.createElement('div'), { textContent: line })));
    tip.hidden = false;
    // Am rechten Rand einrücken, damit der Tooltip nicht aus der Karte ragt.
    tip.style.left = `${Math.min(Math.max(Number(target.dataset.x) + 12, 0), Math.max(width - tip.offsetWidth, 0))}px`;
    tip.style.top = `${Math.max(Number(target.dataset.y) - 12, 0)}px`;
  });
  plot.addEventListener('pointerleave', () => (tip.hidden = true));

  // Tabellenansicht: Der Tooltip braucht eine Maus und gutes Sehen. Die Tabelle ist der Weg zu den
  // Werten für Tastatur, Touch und Vorlesehilfen; darum hat jede Karte mit Diagramm diesen Knopf.
  const toggle = card.querySelector<HTMLButtonElement>('.toggle');
  if (toggle && spec.table) {
    toggle.addEventListener('click', () => {
      asTable = !asTable;
      toggle.textContent = asTable ? 'Diagramm' : 'Tabelle';
      toggle.setAttribute('aria-pressed', String(asTable));
      render();
    });
  } else if (toggle) {
    toggle.hidden = true;
  }
  render();
}

// ---------- Demo-Daten und Start ----------

const DAYS = Array.from({ length: 14 }, (_, i) => `${String(i + 1).padStart(2, '0')}.11.`);
const VISITS = [120, 135, 128, 160, 190, 240, 230, 180, 175, 210, 260, 300, 280, 320];
const ORDERS: Series[] = [
  { label: 'Neu', color: 'var(--viz-1)', values: [4, 6, 5, 8, 9, 12, 11, 7, 6, 9, 13, 15, 12, 16] },
  { label: 'Wiederkehrend', color: 'var(--viz-2)', values: [2, 2, 3, 3, 5, 6, 7, 4, 3, 4, 6, 8, 9, 9] },
];
const STAGES = [
  { label: 'Besucht', count: 3028 },
  { label: 'Warenkorb', count: 612 },
  { label: 'Kasse', count: 301 },
  { label: 'Bestellt', count: 214 },
];
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
// Künstliches Wochenmuster (abends und am Wochenende mehr) plus EIN Ausreißer (Mi 03:00).
const GRID = WEEKDAYS.map((_, d) => Array.from({ length: 24 }, (_, h) => Math.round(Math.max(0, Math.sin(((h - 8) / 24) * Math.PI * 2) * 20 + 14 + (d > 4 ? 10 : 0)))));
GRID[2]![3] = 900;

if (typeof document !== 'undefined') {
  const card = (id: string): HTMLElement => document.getElementById(id)!;
  mountChart(card('visits'), {
    draw: (w) => areaChart(w, VISITS, DAYS, 'Besuche'),
    table: { head: ['Tag', 'Besuche'], rows: DAYS.map((d, i) => [d, VISITS[i]!]) },
  });
  mountChart(card('orders'), {
    draw: (w) => columnChart(w, ORDERS, DAYS),
    table: { head: ['Tag', ...ORDERS.map((s) => s.label)], rows: DAYS.map((d, i) => [d, ...ORDERS.map((s) => s.values[i]!)]) },
  });
  mountChart(card('heat'), {
    draw: (w) => heatmap(w, GRID, WEEKDAYS),
    table: { head: ['Tag', 'Summe', 'Stärkste Stunde'], rows: WEEKDAYS.map((d, i) => [d, GRID[i]!.reduce((a, b) => a + b, 0), `${GRID[i]!.indexOf(Math.max(...GRID[i]!))}:00`]) },
  });
  // Funnel: die Zahlen stehen schon als Text da, kein Umschalter nötig.
  mountChart(card('funnel'), { draw: () => funnel(STAGES) });
  document.querySelector('#kpi-spark')!.innerHTML = sparkline(VISITS);
} else {
  const fail = (message: string): never => {
    throw new Error(message);
  };
  const same = (a: unknown, b: unknown): void => void (JSON.stringify(a) === JSON.stringify(b) || fail(`${JSON.stringify(a)} !== ${JSON.stringify(b)}`));

  same(niceTicks(87), [0, 50, 100]);
  same(niceTicks(320), [0, 200, 400]);
  same(niceTicks(0.7), [0, 0.25, 0.5, 0.75]);
  same(niceTicks(0), [0, 1]);

  // Ausreißer 900 bestimmt die Skala nicht.
  const domain = heatDomain(GRID.flat());
  same(domain.max < 100, true);
  same(heatShare(900, domain), 1);
  same(heatShare(domain.min, domain), 0);
  same(heatDomain([]), { min: 1, max: 1 });

  const svg = areaChart(400, VISITS, DAYS, 'Besuche');
  same((svg.match(/class="hit"/g) ?? []).length, 14);
  same(/NaN|undefined/.test(svg + columnChart(400, ORDERS, DAYS) + heatmap(400, GRID, WEEKDAYS) + sparkline(VISITS) + funnel(STAGES)), false);
  same(/NaN/.test(areaChart(400, [5], ['x'], 'ein Punkt') + areaChart(400, [0, 0], ['a', 'b'], 'nur Nullen')), false);
  same(areaChart(400, [], [], 'leer'), '');
  // Oberstes Segment rund (Q mit Radius), unteres eckig (Radius 0 → Q fällt auf die Ecke).
  same((columnChart(400, ORDERS, DAYS).match(/class="bar"/g) ?? []).length, 28);
  same(funnel(STAGES).includes('20 % der Vorstufe'), true);
  same(areaChart(300, [1], ['<b>'], '"x"').includes('<b>'), false);
  console.log('ok: Achsenwerte, Heatmap-Skala, SVG ohne NaN, Randfälle');
}
