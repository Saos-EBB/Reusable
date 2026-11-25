/*
 * Kollision mit Raster-Beschleunigung: Kreise, gedrehte Boxen, begehbare Oberkanten mit Stufenhöhe
 *
 * Wozu:      Eine Spielfigur (Kreis mit Radius, Füße auf Höhe y) soll nicht durch Bäume und Mauern
 *            laufen, aber auf niedrige Dinge hinaufsteigen und oben darauf stehen können. Bei
 *            hunderten Hindernissen darf nicht jedes pro Frame geprüft werden.
 * Ablauf:    1. Jedes Hindernis beim Anlegen in alle Rasterzellen eintragen, die es berührt.
 *            2. Abfrage: nur die Zellen um die Figur durchgehen, Doppelte per Stempel überspringen.
 *            3. groundAt: höchste Oberkante unter dem Punkt, die höchstens eine Stufe über den
 *               Füßen liegt (sonst zählt nur das Gelände).
 *            4. resolve: aus jedem Hindernis herausschieben, dessen Oberkante MEHR als eine Stufe
 *               über den Füßen liegt. Kreis: entlang der Verbindungslinie. Box: Figur in das
 *               Koordinatensystem der Box drehen, nächsten Punkt per clamp bestimmen, zurückdrehen.
 *            5. Bis zu drei Durchgänge, weil das Herausschieben in ein anderes Hindernis führen kann.
 * Herkunft:  AoeGrinder: src/collision.ts (add, near, groundAt, push, resolve), Spec docs/map-audit.md
 *            Weggelassen: Rampen mit Höhenfunktion, Unterkanten (Durchgänge), Ausweich-Steuerung
 *            (steer), Treppen-Routen, Schwerkraft (settle), Kartenrand.
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node kollision-raster-kreise-boxen.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node kollision-raster-kreise-boxen.ts;
 *            am 2026-11-25 auch mit lib DOM (Demo-Hilfsfunktion heißt nearly, nicht close: das kollidierte mit window.close)
 */

/** Stufenhöhe: so viel höher als die Füße darf eine Kante liegen, damit man noch hinaufkommt. */
const STEP = 0.6;
/**
 * Kantenlänge einer Rasterzelle. Faustregel: etwas größer als die meisten Hindernisse. Zu klein:
 * große Hindernisse stehen in sehr vielen Zellen. Zu groß: jede Zelle enthält fast alles.
 * Im Original ist es dieselbe Zellgröße wie im Kartengenerator, damit beide dasselbe Raster meinen.
 */
const CELL = 8;
/**
 * Toleranz für "berührt gerade noch": Nach dem Herausschieben ist der Abstand rechnerisch genau
 * der Radius, durch Rundung aber manchmal ein Haar kleiner. Ohne Toleranz würde die Figur dann
 * in jedem Frame erneut als Treffer gemeldet.
 */
const EPS = 1e-9;

interface Position {
  x: number;
  y: number; // Höhe der Füße
  z: number;
}

interface Circle {
  kind: "circle";
  x: number;
  z: number;
  r: number;
  top: number; // absolute Höhe der Oberkante; Infinity = unüberwindbare Wand
  seen: number;
}

interface Box {
  kind: "box";
  x: number;
  z: number;
  hw: number; // halbe Breite (lokale x-Achse)
  hd: number; // halbe Tiefe (lokale z-Achse)
  cos: number; // Drehung einmal beim Anlegen ausrechnen, nicht bei jeder Abfrage
  sin: number;
  top: number;
  seen: number;
}

type Collider = Circle | Box;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

class CollisionWorld {
  private readonly grid = new Map<number, Collider[]>();
  private stamp = 0;
  private readonly terrain: (x: number, z: number) => number;

  constructor(terrain: (x: number, z: number) => number = () => 0) {
    this.terrain = terrain;
  }

  /**
   * Zwei Zellindizes in eine Zahl packen: Zahlen sind als Map-Schlüssel deutlich schneller als
   * Strings wie "3,-2". Grenze: gilt nur für Indizes von -512 bis 511, also Karten bis
   * 512 * CELL Einheiten in jede Richtung. Darüber kollidieren Schlüssel.
   */
  private static cellKey(ix: number, iz: number): number {
    return (ix + 512) * 1024 + iz + 512;
  }

  /** Ruft visit für jede Zelle auf, die der Kreis um (x, z) mit Radius reach berührt. */
  private static forCells(x: number, z: number, reach: number, visit: (key: number) => void): void {
    // Math.floor, nicht Math.trunc: trunc würde -0.5 und +0.5 in dieselbe Zelle 0 legen.
    for (let ix = Math.floor((x - reach) / CELL); ix <= Math.floor((x + reach) / CELL); ix++) {
      for (let iz = Math.floor((z - reach) / CELL); iz <= Math.floor((z + reach) / CELL); iz++) {
        visit(CollisionWorld.cellKey(ix, iz));
      }
    }
  }

  private add<T extends Collider>(collider: T, reach: number): T {
    CollisionWorld.forCells(collider.x, collider.z, reach, (key) => {
      const cell = this.grid.get(key);
      if (cell) cell.push(collider);
      else this.grid.set(key, [collider]);
    });
    return collider;
  }

  addCircle(x: number, z: number, r: number, top = Infinity): Circle {
    return this.add({ kind: "circle", x, z, r, top, seen: 0 }, r);
  }

  /** Box mit Breite w, Tiefe d, um den Winkel ry (Bogenmaß) um die Hochachse gedreht. */
  addBox(x: number, z: number, w: number, d: number, ry = 0, top = Infinity): Box {
    const box: Box = { kind: "box", x, z, hw: w / 2, hd: d / 2, cos: Math.cos(ry), sin: Math.sin(ry), top, seen: 0 };
    // Reichweite = halbe Diagonale: der Umkreis deckt die Box in jeder Drehung ab.
    return this.add(box, Math.hypot(w, d) / 2);
  }

  /** Hindernisse aus allen Zellen, die der Kreis um (x, z) berührt. Jedes genau einmal. */
  near(x: number, z: number, r: number): Collider[] {
    // Ein Hindernis steht in mehreren Zellen. Statt ein Set zu füllen, bekommt jede Abfrage eine
    // laufende Nummer; wer sie schon trägt, wurde in dieser Abfrage bereits gefunden.
    this.stamp++;
    const found: Collider[] = [];
    CollisionWorld.forCells(x, z, r, (key) => {
      for (const collider of this.grid.get(key) ?? []) {
        if (collider.seen !== this.stamp) {
          collider.seen = this.stamp;
          found.push(collider);
        }
      }
    });
    return found;
  }

  private static contains(c: Collider, x: number, z: number): boolean {
    const dx = x - c.x;
    const dz = z - c.z;
    if (c.kind === "circle") return dx * dx + dz * dz <= c.r * c.r; // ohne Wurzel vergleichen
    // Punkt in das Koordinatensystem der Box drehen; dort ist sie achsparallel.
    return Math.abs(dx * c.cos - dz * c.sin) <= c.hw && Math.abs(dx * c.sin + dz * c.cos) <= c.hd;
  }

  /** Höhe, auf der man an (x, z) steht, wenn die Füße gerade auf currentY sind. */
  groundAt(x: number, z: number, currentY: number): number {
    let ground = this.terrain(x, z);
    for (const c of this.near(x, z, 0)) {
      // Nur Oberkanten, die man von currentY aus erreicht. Ein Dach über dem Kopf zählt nicht.
      if (CollisionWorld.contains(c, x, z) && c.top > ground && c.top <= currentY + STEP) ground = c.top;
    }
    return ground;
  }

  /** Schiebt pos aus einem Hindernis. Liefert true, wenn geschoben wurde. */
  private static push(c: Collider, pos: Position, radius: number): boolean {
    // Niedrig genug zum Hinaufsteigen: dann blockiert das Hindernis nicht, groundAt hebt die Figur an.
    if (pos.y + STEP >= c.top) return false;
    const dx = pos.x - c.x;
    const dz = pos.z - c.z;

    if (c.kind === "circle") {
      const distance = Math.hypot(dx, dz);
      const min = c.r + radius;
      if (distance >= min - EPS) return false;
      // Genau im Mittelpunkt gibt es keine Richtung (Division durch 0): dann feste Richtung +x.
      const nx = distance > 0.0001 ? dx / distance : 1;
      const nz = distance > 0.0001 ? dz / distance : 0;
      pos.x = c.x + nx * min;
      pos.z = c.z + nz * min;
      return true;
    }

    const lx = dx * c.cos - dz * c.sin; // Position im Koordinatensystem der Box
    const lz = dx * c.sin + dz * c.cos;
    const ox = lx - clamp(lx, -c.hw, c.hw); // Abstand zum nächsten Punkt der Box
    const oz = lz - clamp(lz, -c.hd, c.hd);
    const distance = Math.hypot(ox, oz);
    if (distance >= radius - EPS) return false;

    let px: number;
    let pz: number;
    if (distance > 0.0001) {
      // Mittelpunkt liegt außerhalb: von der nächsten Kante oder Ecke weg.
      px = (ox / distance) * (radius - distance);
      pz = (oz / distance) * (radius - distance);
    } else {
      // Mittelpunkt liegt in der Box: über die nächstgelegene Seite hinaus.
      const exitX = c.hw - Math.abs(lx);
      const exitZ = c.hd - Math.abs(lz);
      px = exitX < exitZ ? Math.sign(lx || 1) * (exitX + radius) : 0;
      pz = exitX < exitZ ? 0 : Math.sign(lz || 1) * (exitZ + radius);
    }
    // Verschiebung zurück ins Weltsystem drehen (Umkehrung der Drehung oben).
    pos.x += px * c.cos + pz * c.sin;
    pos.z += -px * c.sin + pz * c.cos;
    return true;
  }

  /**
   * Schiebt pos aus allen blockierenden Hindernissen. Weil nur senkrecht zur Oberfläche geschoben
   * wird, bleibt die Bewegung parallel zur Wand erhalten: die Figur gleitet daran entlang.
   */
  resolve(pos: Position, radius: number): boolean {
    let hit = false;
    // Mehrere Durchgänge: das Herausschieben aus A kann in B hineinführen (Ecke zwischen zwei
    // Mauern). Drei reichen in der Praxis; die feste Grenze verhindert eine Endlosschleife.
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const c of this.near(pos.x, pos.z, radius)) {
        if (CollisionWorld.push(c, pos, radius)) moved = hit = true;
      }
      if (!moved) break;
    }
    return hit;
  }
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
const nearly = (a: number, b: number) => Math.abs(a - b) < 1e-9;

const world = new CollisionWorld();
const tree = world.addCircle(0, 0, 1); // Wand: top = Infinity
world.addCircle(100, 100, 1);
const plaza = world.addCircle(40, 40, 15, 0.3); // großer flacher Kreis über viele Zellen

// Raster: nur Nahes wird geliefert, und das große Hindernis trotz vieler Zellen nur einmal.
check(world.near(0.5, 0, 0.5).length === 1 && world.near(0.5, 0, 0.5)[0] === tree, "nur der Baum ist nah");
check(world.near(40, 40, 20).filter((c) => c === plaza).length === 1, "keine Doppelten");
check(world.near(-50, -50, 1).length === 0, "leere Gegend");

// Kreis: Figur (Radius 0.5) steckt im Baum und wird an den Rand geschoben.
const p: Position = { x: 0.5, y: 0, z: 0 };
check(world.resolve(p, 0.5) && nearly(p.x, 1.5) && nearly(p.z, 0), "aus dem Kreis geschoben");
check(!world.resolve(p, 0.5), "danach frei");

// Stufenhöhe: 0.3 hoch ist begehbar (keine Kollision, Boden hebt sich).
const onPlaza: Position = { x: 40, y: 0, z: 40 };
check(!world.resolve(onPlaza, 0.5), "niedrige Kante blockiert nicht");
check(world.groundAt(40, 40, 0) === 0.3, "man steht oben");

// Kiste 2 hoch: von unten eine Wand, von einer Höhe ab 1.4 aus begehbar.
world.addBox(20, 0, 2, 2, 0, 2);
check(world.groundAt(20, 0, 0) === 0, "von unten nicht erreichbar");
check(world.groundAt(20, 0, 1.5) === 2, "von 1.5 aus erreichbar (1.5 + 0.6 >= 2)");
const atCrate: Position = { x: 18.8, y: 0, z: 0 };
check(world.resolve(atCrate, 0.5) && nearly(atCrate.x, 18.5), "Kiste blockiert am Boden");
const above: Position = { x: 18.8, y: 1.5, z: 0 };
check(!world.resolve(above, 0.5), "auf Höhe 1.5 blockiert sie nicht mehr");

// Gleiten: Mauer bei x = 2..3. Die Figur wird nur in x zurückgeschoben, z bleibt erhalten.
world.addBox(2.5, 30, 1, 10);
const slider: Position = { x: 1.8, y: 0, z: 31 };
check(world.resolve(slider, 0.5) && nearly(slider.x, 1.5) && slider.z === 31, "gleitet an der Mauer");

// Gedrehte Box: 4 x 1, um 45 Grad gedreht. Ihre lange Achse zeigt dann nach (cos, -sin).
const angle = Math.PI / 4;
world.addBox(60, 0, 4, 1, angle);
const inside: Position = { x: 60 + 1.5 * Math.cos(angle), y: 0, z: -1.5 * Math.sin(angle) };
const beside: Position = { x: 61.9, y: 0, z: 0 }; // läge in der ungedrehten Box, in der gedrehten nicht
check(world.resolve(inside, 0.3), "Punkt auf der gedrehten Achse steckt in der Box");
check(!world.resolve(inside, 0.3), "nach dem Herausschieben frei");
check(!world.resolve(beside, 0.3), "Drehung wird berücksichtigt");

// Mittelpunkt genau im Kreiszentrum: keine Division durch 0.
const center: Position = { x: 0, y: 0, z: 0 };
check(world.resolve(center, 0.5) && nearly(center.x, 1.5), "Sonderfall Mittelpunkt");

// Ecke aus zwei Mauern: nach EINEM Aufruf frei von beiden (dafür die Durchgänge in resolve).
world.addBox(80, 0, 1, 6); // senkrecht, x = 79.5..80.5
world.addBox(82.5, -2.5, 6, 1); // waagrecht, z = -3..-2
const corner: Position = { x: 80.8, y: 0, z: -1.8 };
world.resolve(corner, 0.5);
check(!world.resolve(corner, 0.5), "in der Ecke nach einem Aufruf frei von beiden");
console.log("ok");
