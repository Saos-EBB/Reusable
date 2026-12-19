/*
 * Baum zeichnen ohne Bibliothek: Teilbäume per Kontur dicht nebeneinander (vereinfachter Reingold-Tilford)
 *
 * Wozu:      Ein Baum (Verlauf, Organigramm, Abhängigkeiten) soll als Grafik möglichst schmal werden, ohne
 *            dass sich Knoten oder Beschriftungen überlappen. Eine Zeile je Ebene, x aus der Breite der
 *            Teilbäume. Rechnet ohne DOM (Textbreite geschätzt), also auch in Node, im Worker oder vor
 *            dem Laden der Schrift.
 * Ablauf:    1. Jeder Teilbaum kennt je Zeile, wie weit er links und rechts von seiner Wurzel reicht
 *               (seine "Kontur": Knoten plus Beschriftung rechts daneben).
 *            2. Kinder von links nach rechts setzen: jedes so weit links, wie es JEDE gemeinsame Zeile
 *               erlaubt (Versatz = max über die Zeilen von rechter Kontur bisher - linker Kontur neu).
 *            3. Den Elternknoten mittig über das erste und letzte Kind setzen, alles darauf verschieben.
 *            4. Eigenen Knoten samt Beschriftung in seine Zeile der Kontur eintragen.
 *            5. Zweiter Durchlauf: relative x zu absoluten Koordinaten, y = Tiefe * Zeilenhöhe.
 * Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/layout-desktop.ts (dort zusätzlich: Beschriftungen, die bei
 *            zu breitem Baum um 90° gedreht unter Blättern hängen, und Wurzelbeschriftung links oder rechts)
 * Braucht:   nichts (Node 22)
 * Starten:   node baum-layout-mit-konturen.ts
 * Geprüft:   ja, am 2026-12-02 mit node baum-layout-mit-konturen.ts und tsc --noEmit --strict;
 *            Ausgabe gleich der Python-Fassung
 *
 * Warum Konturen statt "Breite des Teilbaums": Mit nur einer Breite je Teilbaum reserviert eine lange
 * Beschriftung oben ihren Platz auch in allen Zeilen darunter. Mit Konturen dürfen sich Teilbäume
 * ineinanderschieben, solange sich keine Zeile überschneidet. Weil jede Zeile nur eine Ebene enthält,
 * ist das die ganze Kollisionsprüfung (kein Threading wie im vollen Reingold-Tilford nötig: die Konturen
 * sind Maps, das kostet O(Tiefe) je Geschwister-Paar statt O(1)).
 */

export interface TreeNode {
  label: string;
  children: TreeNode[];
}

export interface Placed {
  node: TreeNode;
  x: number;
  y: number;
  depth: number;
  labelX: number; // Beginn der Beschriftung
  labelW: number;
  parent: Placed | null;
}

export interface LayoutOptions {
  row: number; // Abstand der Ebenen
  radius: number; // halbe Knotenbreite
  gap: number; // Knoten → Beschriftung
  air: number; // nach der Beschriftung, bevor in der Zeile etwas anderes kommt
  fontSize: number;
  charWidth: number; // Breite je Zeichen in em (Monospace: 0.6 ist für viele Schriften richtig)
  side: number; // Rand links/rechts
}

const DEFAULTS: LayoutOptions = { row: 60, radius: 6, gap: 6, air: 10, fontSize: 12, charWidth: 0.6, side: 16 };

// Geschätzte Textbreite. Mit einer Monospace-Schrift stimmt das exakt; mit Proportionalschrift die Breite
// lieber messen (canvas measureText) und hier hineingeben.
const textWidth = (s: string, o: LayoutOptions): number => [...s].length * o.fontSize * o.charWidth;

type Contour = Map<number, [number, number]>; // Zeile → [links, rechts] relativ zur Wurzel des Teilbaums

function add(c: Contour, row: number, l: number, r: number): void {
  const e = c.get(row);
  c.set(row, e ? [Math.min(e[0], l), Math.max(e[1], r)] : [l, r]);
}

export function layoutTree(root: TreeNode, options: Partial<LayoutOptions> = {}) {
  const o: LayoutOptions = { ...DEFAULTS, ...options };
  const xs = new Map<TreeNode, number>(); // x relativ zur Wurzel des gerade berechneten Teilbaums

  // Durchlauf 1: Kontur und relative x je Teilbaum.
  const visit = (t: TreeNode, depth: number): { contour: Contour; members: TreeNode[] } => {
    const contour: Contour = new Map();
    const members: TreeNode[] = [t];
    if (t.children.length) {
      const subs = t.children.map((c) => visit(c, depth + 1));
      const offs: number[] = [];
      subs.forEach((sub, i) => {
        let off = i ? offs[i - 1]! : 0; // nie links vom vorigen Geschwister (Reihenfolge bleibt)
        if (i) for (const [row, [l]] of sub.contour) {
          const e = contour.get(row);
          if (e) off = Math.max(off, e[1] - l);
        }
        offs.push(off);
        for (const [row, [l, r]] of sub.contour) add(contour, row, l + off, r + off);
      });
      // Elternknoten mittig über erstem und letztem Kind: alles um `mid` nach links schieben.
      const mid = (offs[0]! + offs[offs.length - 1]!) / 2;
      for (const [row, [l, r]] of contour) contour.set(row, [l - mid, r - mid]);
      subs.forEach((sub, i) => {
        for (const n of sub.members) xs.set(n, xs.get(n)! + offs[i]! - mid);
        members.push(...sub.members);
      });
    }
    xs.set(t, 0);
    // Der Knoten selbst: links sein Radius, rechts Radius + Abstand + Beschriftung + Luft.
    add(contour, depth, -o.radius - 2, o.radius + o.gap + textWidth(t.label, o) + o.air);
    return { contour, members };
  };
  const { contour } = visit(root, 0);
  const left = Math.min(...[...contour.values()].map((e) => e[0]));
  const right = Math.max(...[...contour.values()].map((e) => e[1]));
  const rootX = o.side - left;

  // Durchlauf 2: absolute Lage.
  const nodes: Placed[] = [];
  const place = (t: TreeNode, depth: number, parent: Placed | null): void => {
    const x = rootX + xs.get(t)!;
    const p: Placed = {
      node: t, x, y: o.side + depth * o.row, depth, parent,
      labelX: x + o.radius + o.gap, labelW: textWidth(t.label, o),
    };
    nodes.push(p);
    for (const c of t.children) place(c, depth + 1, p);
  };
  place(root, 0, null);
  return { nodes, width: right - left + 2 * o.side, height: 2 * o.side + Math.max(...nodes.map((n) => n.depth)) * o.row };
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const n = (label: string, ...children: TreeNode[]): TreeNode => ({ label, children });
const tree = n('Start',
  n('Grundlagen mit langer Beschriftung', n('A'), n('B')),
  n('Mitte', n('Teil 1', n('x'), n('y'), n('z')), n('Teil 2')),
  n('Ende', n('fertig')),
);

// Eine Zelle der ASCII-Ausgabe = 1 Zeichen = fontSize * charWidth Einheiten. Mit radius 0 und gap/air als
// Vielfache davon ist die Grafik zeichengenau.
const CW = 12 * 0.6;
const { nodes, width } = layoutTree(tree, { radius: 0, gap: CW, air: CW, side: CW, row: 1 });
const cols = Math.round(width / CW);
const lines = Array.from({ length: 4 }, () => Array<string>(cols).fill(' '));
for (const p of nodes) {
  const c = Math.round(p.x / CW), line = lines[p.depth]!;
  line[c] = 'o';
  [...p.node.label].forEach((ch, k) => { line[Math.round(p.labelX / CW) + k] = ch; });
}
lines.forEach((l) => console.log(l.join('').trimEnd()));

// Keine Überlappung in einer Zeile: [Knoten .. Ende der Beschriftung] der Reihe nach.
for (let d = 0; d < 4; d++) {
  const row = nodes.filter((p) => p.depth === d).sort((a, b) => a.x - b.x);
  for (let i = 1; i < row.length; i++) check(row[i]!.x >= row[i - 1]!.labelX + row[i - 1]!.labelW, `Zeile ${d} ohne Überlappung`);
}
// Eltern mittig über erstem und letztem Kind.
for (const p of nodes) {
  const kids = nodes.filter((c) => c.parent === p);
  if (kids.length) check(Math.abs(p.x - (kids[0]!.x + kids[kids.length - 1]!.x) / 2) < 1e-9, `${p.node.label} mittig`);
}
// Dicht: "Mitte" rückt unter die lange Beschriftung von "Grundlagen …" (deren Zeile ist eine andere),
// ist also links von deren Ende.
const g = nodes.find((p) => p.node.label.startsWith('Grundlagen'))!;
const m = nodes.find((p) => p.node.label === 'Mitte')!;
check(m.x > g.labelX + g.labelW, 'Geschwister in derselben Zeile: hinter der Beschriftung');
const a = nodes.find((p) => p.node.label === 'Teil 1')!;
check(a.x < g.labelX + g.labelW, 'eine Ebene tiefer darf es unter die lange Beschriftung rücken');
console.log(`nodes=${nodes.length} width=${width.toFixed(1)}`);
console.log('ok');
