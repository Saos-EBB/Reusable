/*
 * Diagramme als reines SVG in React: Fläche/Linie, gestapelte Säulen, Funnel, Heatmap, Sparkline
 *
 * Wozu:      Ein paar Auswertungs-Diagramme ohne Chart-Bibliothek. Jedes Diagramm ist eine kleine
 *            Komponente, die aus Zahlen direkt SVG-Elemente macht. Die Breite kommt vom Container,
 *            die Farben aus CSS-Variablen, jede Karte kann auf eine Tabelle umschalten.
 * Ablauf:    1. useWidth() misst den Container per ResizeObserver; gezeichnet wird erst mit Breite > 0.
 *            2. Skalen sind einfache Funktionen x(i), y(v) im Komponentenrumpf, Achsenwerte aus niceTicks().
 *            3. Hover-Zustand (Index) liegt in der Komponente; daraus entsteht der Tooltip.
 *            4. ChartCard bekommt dieselben Zahlen als `table` und schaltet zwischen beidem um.
 * Herkunft:  YourBrand: frontend/components/analytics/charts.tsx, frontend/app/globals.css (--viz-*)
 * Braucht:   react 19, react-dom 19 (geprüft mit 19.3.1); die Klassen und Farb-Tokens aus
 *            svg-diagramme-ohne-bibliothek.css.
 * Starten:   In ein React-Projekt legen, die CSS-Datei einbinden und <Dashboard /> rendern.
 *            In Next.js gehört 'use client' in die erste Zeile (Zustand, ResizeObserver).
 * Geprüft:   ja, am 2026-11-15: mit esbuild 0.28 gebündelt und mit Playwright 1.63 (headless Chromium)
 *            geladen: alle Diagramme gezeichnet, Breite folgt dem Fenster, Tooltip, Tabellen-Umschalter,
 *            keine Konsolenfehler; `tsc --noEmit --strict --jsx react-jsx`.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

// Farben nur als Verweis auf CSS-Variablen: dunkel/hell wechselt ohne Neurendern.
const ACCENT = 'var(--viz-1)';
const EMPTY = 'var(--viz-empty)';
const fmt = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });

// ---------- Rechnen ----------

/** „Saubere“ Achsenwerte: 0 und zwei bis vier runde Schritte bis mindestens max (87 → 0, 50, 100). */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 3;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const ticks = [0];
  while (ticks[ticks.length - 1]! < max) ticks.push(+(ticks[ticks.length - 1]! + step).toFixed(6));
  return ticks;
}

// ---------- Breite messen ----------

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  // useLayoutEffect statt useEffect: die erste Messung passiert vor dem ersten Malen, das Diagramm
  // blitzt nicht erst leer auf. (Nur im Browser; bei Server-Rendering bleibt width 0 und es wird
  // nichts gezeichnet, was genau richtig ist.)
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

// ---------- Tooltip und Karte ----------

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: string[];
}

function Tooltip({ tip, width }: { tip: Tip | null; width: number }) {
  if (!tip) return null;
  // Am rechten Rand einrücken, sonst ragt er aus der Karte.
  const left = Math.min(Math.max(tip.x + 12, 0), Math.max(width - 160, 0));
  return (
    <div className="tip" role="status" style={{ left, top: Math.max(tip.y - 12, 0) }}>
      <small>{tip.title}</small>
      {tip.rows.map((row) => <div key={row}>{row}</div>)}
    </div>
  );
}

export interface TableData {
  head: string[];
  rows: (string | number)[][];
}

// Der Tooltip braucht Maus und gutes Sehen. Die Tabelle ist der Weg zu den Werten für alle anderen;
// darum gehört der Umschalter in die Karte und nicht in einzelne Diagramme.
export function ChartCard(props: { title: string; table?: TableData; wide?: boolean; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={props.wide ? 'card wide' : 'card'}>
      <header>
        <h2>{props.title}</h2>
        {props.table && (
          <button type="button" className="toggle" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
            {asTable ? 'Diagramm' : 'Tabelle'}
          </button>
        )}
      </header>
      {asTable && props.table ? (
        <div className="table-wrap">
          <table>
            <thead><tr>{props.table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {props.table.rows.map((row, r) => (
                <tr key={r}>{row.map((cell, c) => <td key={c}>{typeof cell === 'number' ? fmt(cell) : cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : props.children}
    </section>
  );
}

// ---------- Achsen ----------

const M = { top: 12, right: 12, bottom: 24, left: 40 };
const HEIGHT = 200;

function Axes(props: { width: number; ticks: number[]; y: (v: number) => number; labels: string[]; x: (i: number) => number }) {
  const { width, ticks, y, labels, x } = props;
  const every = Math.ceil(labels.length / Math.max(Math.floor((width - M.left - M.right) / 64), 1));
  const last = labels.length - 1;
  return (
    <g>
      {ticks.map((t) => (
        <g key={t}>
          <line className="grid" x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} />
          <text className="axis" x={M.left - 6} y={y(t)} dy="0.32em" textAnchor="end">{fmt(t)}</text>
        </g>
      ))}
      {labels.map((label, i) => i % every === 0 && (
        // Randbeschriftungen bündig (start/end), sonst ragen sie über die Zeichenfläche hinaus.
        <text key={i} className="axis" y={HEIGHT - 6}
          x={i === 0 ? M.left : i === last ? width - M.right : x(i)}
          textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{label}</text>
      ))}
    </g>
  );
}

// ---------- Fläche/Linie ----------

export function AreaChart({ values, labels, seriesLabel }: { values: number[]; labels: string[]; seriesLabel: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = values.length;
  const ticks = niceTicks(Math.max(...values, 0));
  const top = ticks[ticks.length - 1]!;
  const plotW = Math.max(width - M.left - M.right, 1);
  const plotH = HEIGHT - M.top - M.bottom;
  const x = (i: number) => M.left + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
  const y = (v: number) => M.top + plotH - (v / top) * plotH;
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const area = `${line}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const shown = hover ?? n - 1; // ohne Hover sitzt der Punkt auf dem letzten Wert

  // Den nächsten Datenpunkt aus der Zeigerposition berechnen, statt die dünne Linie treffen zu müssen.
  function onMove(event: React.PointerEvent<SVGRectElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const i = Math.round(((event.clientX - rect.left) / rect.width) * (n - 1));
    setHover(Math.min(Math.max(i, 0), n - 1));
  }

  return (
    <div ref={ref} className="plot" style={{ height: HEIGHT }}>
      {/* Erst zeichnen, wenn gemessen ist: mit Breite 0 entstünden negative Maße. */}
      {width > 0 && n > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={seriesLabel}>
          <Axes width={width} ticks={ticks} y={y} labels={labels} x={x} />
          <path d={area} fill={ACCENT} opacity={0.12} />
          <path d={line} fill="none" stroke={ACCENT} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hover !== null && <line className="grid" x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + plotH} />}
          <circle className="dot" cx={x(shown)} cy={y(values[shown]!)} r={4.5} fill={ACCENT} />
          {/* Unsichtbare Fläche ganz oben fängt den Zeiger für das ganze Diagramm. */}
          <rect className="hit" x={M.left} y={M.top} width={plotW} height={plotH} onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
        </svg>
      )}
      <Tooltip width={width} tip={hover === null ? null : { x: x(hover), y: y(values[hover]!), title: labels[hover] ?? '', rows: [`${seriesLabel}: ${fmt(values[hover]!)}`] }} />
    </div>
  );
}

// ---------- Säulen (gestapelt) ----------

export interface Series {
  label: string;
  color: string;
  values: number[];
}

export function ColumnChart({ series, labels }: { series: Series[]; labels: string[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const totals = labels.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const ticks = niceTicks(Math.max(...totals, 0)); // Achse nach der Summe, weil gestapelt
  const top = ticks[ticks.length - 1]!;
  const plotW = Math.max(width - M.left - M.right, 1);
  const plotH = HEIGHT - M.top - M.bottom;
  const slot = plotW / Math.max(n, 1);
  const barW = Math.max(Math.min(slot - 2, 24), 1);
  const x = (i: number) => M.left + slot * i + slot / 2;
  const y = (v: number) => M.top + plotH - (v / top) * plotH;
  const GAP = barW >= 6 ? 2 : 0; // Lücke statt Trennlinie zwischen Segmenten

  return (
    <div ref={ref} className="plot" style={{ height: HEIGHT }}>
      {width > 0 && n > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={series.map((s) => s.label).join(', ')}>
          <Axes width={width} ticks={ticks} y={y} labels={labels} x={x} />
          {labels.map((_, i) => {
            let base = 0;
            const visible = series.filter((s) => (s.values[i] ?? 0) > 0);
            return (
              <g key={i} opacity={hover === null || hover === i ? 1 : 0.55}>
                {visible.map((s, k) => {
                  const y0 = y(base);
                  base += s.values[i]!;
                  const h = Math.max(y0 - y(base) - (k > 0 ? GAP : 0), 0.5);
                  // Nur das oberste Segment rund, und nur oben. <rect rx> kann das nicht, darum ein Pfad.
                  const r = k === visible.length - 1 ? Math.min(4, barW / 2, h) : 0;
                  const bx = x(i) - barW / 2;
                  const by = y0 - (k > 0 ? GAP : 0) - h;
                  return <path key={s.label} fill={s.color}
                    d={`M${bx},${by + h}V${by + r}Q${bx},${by} ${bx + r},${by}H${bx + barW - r}Q${bx + barW},${by} ${bx + barW},${by + r}V${by + h}Z`} />;
                })}
              </g>
            );
          })}
          {/* Hover-Ziel ist die ganze Spalte, nicht die Säule: auch kleine Werte sind treffbar. */}
          {labels.map((_, i) => (
            <rect key={i} className="hit" x={M.left + slot * i} y={M.top} width={slot} height={plotH}
              onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
          ))}
        </svg>
      )}
      <Tooltip width={width} tip={hover === null ? null : {
        x: x(hover), y: y(totals[hover]!), title: labels[hover]!,
        rows: [...series.map((s) => `${s.label}: ${fmt(s.values[hover] ?? 0)}`), `Gesamt: ${fmt(totals[hover]!)}`],
      }} />
    </div>
  );
}

// ---------- Funnel: Balken als divs, kein SVG nötig ----------

export function Funnel({ stages }: { stages: { label: string; count: number }[] }) {
  const first = Math.max(stages[0]?.count ?? 0, 1);
  return (
    <ol className="funnel">
      {stages.map((s, i) => {
        const previous = i ? stages[i - 1]!.count : s.count;
        // Stufen sind eine Reihenfolge, keine Kategorien: eine Farbe, nach unten kräftiger.
        const strength = 45 + (55 * i) / Math.max(stages.length - 1, 1);
        return (
          <li key={s.label}>
            <div className="funnel-row">
              <span>{s.label}</span>
              <b>{fmt(s.count)}</b>
              <span>{i === 0 ? '100 % gesamt' : `${previous > 0 ? Math.round((s.count / previous) * 100) : 0} % der Vorstufe`}</span>
            </div>
            <div className="funnel-track">
              {/* Mindestbreite, damit eine sehr kleine Stufe nicht wie 0 aussieht. */}
              <div style={{ width: `${Math.max((s.count / first) * 100, s.count > 0 ? 1.5 : 0)}%`, background: `color-mix(in oklab, ${ACCENT} ${strength}%, ${EMPTY})` }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ---------- Heatmap ----------

export function Heatmap({ grid, rowLabels, unit }: { grid: number[][]; rowLabels: string[]; unit: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  // Skala bis zum 95. Perzentil: mit dem echten Maximum färbt ein einziger Ausreißer alle anderen
  // Zellen fast gleich blass. Was darüber liegt, bekommt die volle Farbe.
  const nonZero = grid.flat().filter((v) => v > 0).sort((a, b) => a - b);
  const max = Math.max(nonZero[Math.floor((nonZero.length - 1) * 0.95)] ?? 1, 1);
  const min = Math.min(nonZero[0] ?? max, max);
  const LABEL_W = 28;
  const cols = grid[0]?.length ?? 24;
  const cell = Math.max(Math.min((width - LABEL_W) / cols, 22), 6);
  const height = cell * grid.length + 18;
  // 0 ist „nichts“ und bekommt die Leerfarbe; Werte > 0 beginnen bei 12 %, damit sie sich davon abheben.
  const shade = (v: number) =>
    v === 0 ? EMPTY : `color-mix(in oklab, ${ACCENT} ${Math.round(12 + 88 * (max > min ? Math.min((v - min) / (max - min), 1) : 1))}%, ${EMPTY})`;
  const hour = (h: number) => String(h).padStart(2, '0');

  return (
    <div ref={ref} className="plot" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`${unit} nach Tag und Stunde`}>
          {grid.map((row, d) => (
            <g key={d}>
              <text className="axis" x={0} y={d * cell + cell / 2} dy="0.32em">{rowLabels[d]}</text>
              {row.map((v, h) => (
                // fill über style, nicht als Attribut: color-mix() ist CSS und in SVG-Attributen nicht überall erlaubt.
                <rect key={h} className="cell" x={LABEL_W + h * cell + 1} y={d * cell + 1} width={cell - 2} height={cell - 2}
                  rx={Math.min(3, cell / 4)} style={{ fill: shade(v) }}
                  onPointerEnter={() => setTip({ x: LABEL_W + h * cell, y: d * cell, title: `${rowLabels[d]}, ${hour(h)}:00`, rows: [`${fmt(v)} ${unit}`] })}
                  onPointerLeave={() => setTip(null)} />
              ))}
            </g>
          ))}
          {[0, 6, 12, 18, 23].filter((h) => h < cols).map((h) => (
            <text key={h} className="axis" x={LABEL_W + h * cell + cell / 2} y={grid.length * cell + 13} textAnchor="middle">{hour(h)}</text>
          ))}
        </svg>
      )}
      <Tooltip tip={tip} width={width} />
    </div>
  );
}

// ---------- Sparkline: feste Größe, dekorativ ----------

export function Sparkline({ values }: { values: number[] }) {
  const W = 72, H = 28, P = 3;
  if (values.length < 2) return null; // eine Linie braucht zwei Punkte; sonst Division durch 0
  const max = Math.max(...values, 1);
  const points = values.map((v, i) => [P + (i / (values.length - 1)) * (W - 2 * P), H - P - (v / max) * (H - 2 * P)] as const);
  const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const [lastX, lastY] = points[points.length - 1]!;
  return (
    // aria-hidden: die Zahl steht als Text daneben, die Linie ist nur Beiwerk.
    <svg width={W} height={H} aria-hidden="true">
      <path d={`${d}L${lastX},${H - P}L${P},${H - P}Z`} fill={ACCENT} opacity={0.12} />
      <path d={d} fill="none" stroke={ACCENT} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle className="dot" cx={lastX} cy={lastY} r={3} fill={ACCENT} />
    </svg>
  );
}

// ---------- Demo ----------

const DAYS = Array.from({ length: 14 }, (_, i) => `${String(i + 1).padStart(2, '0')}.11.`);
const VISITS = [120, 135, 128, 160, 190, 240, 230, 180, 175, 210, 260, 300, 280, 320];
const ORDERS: Series[] = [
  { label: 'Neu', color: 'var(--viz-1)', values: [4, 6, 5, 8, 9, 12, 11, 7, 6, 9, 13, 15, 12, 16] },
  { label: 'Wiederkehrend', color: 'var(--viz-2)', values: [2, 2, 3, 3, 5, 6, 7, 4, 3, 4, 6, 8, 9, 9] },
];
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const GRID = WEEKDAYS.map((_, d) => Array.from({ length: 24 }, (_, h) => Math.round(Math.max(0, Math.sin(((h - 8) / 24) * Math.PI * 2) * 20 + 14 + (d > 4 ? 10 : 0)))));
GRID[2]![3] = 900; // ein Ausreißer, der die Skala nicht bestimmen darf

export function Dashboard() {
  return (
    <main className="dashboard">
      <section className="card kpi">
        <p className="label">Besuche (14 Tage)</p>
        <div className="kpi-row"><p className="value">3.028</p><Sparkline values={VISITS} /></div>
      </section>
      <ChartCard wide title="Besuche pro Tag" table={{ head: ['Tag', 'Besuche'], rows: DAYS.map((d, i) => [d, VISITS[i]!]) }}>
        <AreaChart values={VISITS} labels={DAYS} seriesLabel="Besuche" />
      </ChartCard>
      <ChartCard title="Bestellungen" table={{ head: ['Tag', 'Neu', 'Wiederkehrend'], rows: DAYS.map((d, i) => [d, ORDERS[0]!.values[i]!, ORDERS[1]!.values[i]!]) }}>
        <ColumnChart series={ORDERS} labels={DAYS} />
      </ChartCard>
      <ChartCard title="Weg zur Bestellung">
        <Funnel stages={[{ label: 'Besucht', count: 3028 }, { label: 'Warenkorb', count: 612 }, { label: 'Bestellt', count: 214 }]} />
      </ChartCard>
      <ChartCard wide title="Aufrufe nach Wochentag und Stunde" table={{ head: ['Tag', 'Summe'], rows: WEEKDAYS.map((d, i) => [d, GRID[i]!.reduce((a, b) => a + b, 0)]) }}>
        <Heatmap grid={GRID} rowLabels={WEEKDAYS} unit="Aufrufe" />
      </ChartCard>
    </main>
  );
}
