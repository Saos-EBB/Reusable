/*
 * Game-Loop: gedeckeltes dt, getrennte Simulation und Darstellung, Hitstop und Zeitlupe über die Sim-Zeit
 *
 * Wozu:      Ein Loop, in dem Pause, Treffer-Stopp (Hitstop) und Zeitlupe keine Sonderfälle in jedem System sind.
 *            Es gibt zwei Zeiten: die echte Frame-Zeit `dt` für Kamera, Animation und Effekte und die Sim-Zeit `simDt`
 *            für die Spielregeln. Hitstop und Zeitlupe sind nur Faktoren auf simDt.
 * Ablauf:    1. dt = Zeit seit dem letzten Frame, auf 50 ms gedeckelt.
 *            2. Eingabe pollen (Gamepad hat keine Events).
 *            3. simDt = hitstopDt(dt) × Zeitlupen-Faktoren.
 *            4. Nur wenn nicht pausiert und simDt > 0: Spieluhr `now` weiterzählen und update(simDt) aufrufen.
 *            5. updateVisuals(dt) und render() laufen IMMER, auch in der Pause.
 *            6. Neustart: alle Systeme setzen sich über einen Reset-Kanal in fester Rangfolge zurück.
 * Herkunft:  AoeGrinder: src/main.ts (loop, updateVisuals), src/fx/impact.ts (hitstop, hitstopDt), src/hooks.ts (runReset)
 * Braucht:   nichts. Im Browser treibt requestAnimationFrame den Loop, die Demo füttert ihn mit festen Zeitstempeln.
 * Starten:   node spielschleife-dt-hitstop.ts
 * Geprüft:   ja, am 2026-11-16 mit node v22 (Demo mit Assertions) und tsc --noEmit --strict
 */

// Ohne Deckel: Tab im Hintergrund, 3 s später zurück -> ein Frame mit dt = 3000 ms, alles springt durch Wände.
const MAX_DT_MS = 50;

type Entity = { dist: number; animDt: number; animated: number; group: number };

// ---------- Hitstop: die Spielzeit steht für ein paar Millisekunden fast still, Effekte laufen weiter ----------
class Hitstop {
  private left = 0;
  private lastAt = -1e9;
  // scale: wie schnell die Spielzeit im Stopp weiterläuft (0 = steht). gapMs: höchstens ein Stopp pro Zeitfenster,
  // sonst friert das Spiel bei vielen Treffern hintereinander dauerhaft ein.
  // (Als Felder statt Konstruktor-Parameter-Eigenschaften, weil `node datei.ts` nur Typen entfernt und diese Kurzform nicht kennt.)
  readonly scale = 0.05;
  readonly gapMs = 250;

  trigger(ms: number, realNow: number) {
    if (realNow - this.lastAt < this.gapMs) return;   // echte Uhr, nicht die Spieluhr: die steht ja gerade
    this.lastAt = realNow;
    this.left = ms;
  }
  get active() { return this.left > 0; }

  // Liefert die Spielzeit dieses Frames. Endet der Stopp mitten im Frame, zählt der Rest normal.
  apply(dt: number) {
    if (this.left <= 0) return dt;
    const used = Math.min(this.left, dt);
    this.left -= used;
    return dt - used + used * this.scale;
  }
}

// ---------- Reset-Kanal: Systeme melden sich mit einem Rang an, Neustart ruft sie in dieser Reihenfolge ----------
// Warum Ränge statt Import-Reihenfolge: manche Resets bauen aufeinander auf (erst Spieler neu, dann Buffs auf den
// neuen Spieler). Die Reihenfolge steht so als Zahl beim Anmelden und hängt nicht daran, welches Modul zuerst lädt.
class ResetChannel {
  private readonly subs: { rank: number; fn: () => void }[] = [];
  on(rank: number, fn: () => void) {
    this.subs.push({ rank, fn });
    this.subs.sort((a, b) => a.rank - b.rank);
  }
  run() { for (const s of this.subs) s.fn(); }
}

class Game {
  now = 0;                // Spieluhr in ms. Läuft NUR mit Sim-Zeit: Cooldowns und Buffs pausieren und verlangsamen von selbst.
  paused = false;
  timeScales: (() => number)[] = [];   // Zeitlupen-Quellen (Boss-Tod, Finisher …); jede liefert einen Faktor 0..1
  readonly hitstop = new Hitstop();
  readonly reset = new ResetChannel();
  entities: Entity[] = [];
  log = { updates: 0, visuals: 0, renders: 0, effectDt: 0 };

  private last = 0;
  private frameNo = 0;

  // Ein Frame. `t` ist der Zeitstempel von requestAnimationFrame.
  frame(t: number) {
    const dt = Math.min(MAX_DT_MS, t - this.last);
    this.last = t;
    this.pollInput();
    const simDt = this.timeScales.reduce((d, scale) => d * scale(), this.hitstop.apply(dt));
    // simDt > 0 prüfen: bei Zeitlupen-Faktor 0 (Standbild) soll update() nicht mit 0 durch Divisionen laufen.
    if (!this.paused && simDt > 0) { this.now += simDt; this.update(simDt); }
    this.updateVisuals(dt);
    this.render();
  }

  start() {
    const tick = (t: number) => { this.frame(t); requestAnimationFrame(tick); };
    // Ersten Zeitstempel merken, sonst ist das erste dt die Zeit seit dem Laden der Seite (vom Deckel abgefangen, aber unnötig).
    requestAnimationFrame(t => { this.last = t; requestAnimationFrame(tick); });
  }

  private pollInput() { /* navigator.getGamepads() auslesen: das Gamepad meldet nichts von selbst */ }

  // Spielregeln: Bewegung, Schaden, Cooldowns. Bekommt nur Sim-Zeit.
  private update(_simDt: number) { this.log.updates++; }

  // Darstellung: Kamera, Animationen, Partikel. Bekommt echte Zeit, damit die Kamera auch in der Pause folgt
  // und Trefferfunken im Hitstop weiterfliegen (das macht den Stopp erst spürbar).
  private updateVisuals(dt: number) {
    this.log.visuals++;
    this.frameNo++;
    for (const e of this.entities) {
      // Weit weg (hinter dem Nebel): gar nicht animieren. Aufgespartes dt verwerfen, sonst springt die Figur beim Auftauchen.
      if (e.dist > 100) { e.animDt = 0; continue; }
      e.animDt += dt;
      // Mittlere Entfernung: nur jeden zweiten Frame, dafür mit dem aufgesparten dt. Die Animation bleibt gleich schnell.
      // `+ e.group` verteilt die Gruppen auf gerade und ungerade Frames, damit nicht alle im selben Frame rechnen.
      if (e.dist > 50 && (this.frameNo + e.group) % 2) continue;
      e.animated += e.animDt;
      e.animDt = 0;
    }
    // Effekte, die zur Spielwelt gehören (Flammen, Geschosse), sollen in der Pause stehen: sie bekommen dt = 0
    // statt einer eigenen Pausen-Abfrage in jedem Effekt.
    this.log.effectDt += this.paused ? 0 : dt;
  }

  private render() { this.log.renders++; }
}

// ---------------------------------------------------------------- Demo
import assert from 'node:assert/strict';

const game = new Game();
game.entities = [
  { dist: 10, animDt: 0, animated: 0, group: 0 },    // nah
  { dist: 70, animDt: 0, animated: 0, group: 0 },    // mittel
  { dist: 200, animDt: 0, animated: 0, group: 0 },   // fern
];
let t = 0;
const step = (ms: number) => { t += ms; game.frame(t); };

// 1. Normale Frames: Spieluhr läuft mit.
for (let i = 0; i < 4; i++) step(16);
assert.equal(game.now, 64);
assert.equal(game.entities[0].animated, 64);
assert.equal(game.entities[1].animated, 64, 'jeder zweite Frame, aber mit doppeltem dt');
assert.equal(game.entities[2].animated, 0, 'ferne Figur wird nicht animiert');

// 2. Langer Aussetzer wird gedeckelt.
step(3000);
assert.equal(game.now, 64 + 50);

// 3. Hitstop: 40 ms fast Stillstand. Ein Frame von 16 ms liefert nur 16 * 0.05 = 0.8 ms Spielzeit.
game.hitstop.trigger(40, t);
const before = game.now;
step(16);
assert.ok(Math.abs(game.now - before - 0.8) < 1e-9);
game.hitstop.trigger(40, t);                         // innerhalb des Zeitfensters: wird ignoriert
step(16); step(16);                                  // im zweiten Frame endet der Stopp: 8 ms gebremst + 8 ms normal
assert.ok(Math.abs(game.now - before - (0.8 + 0.8 + 0.4 + 8)) < 1e-9);
assert.equal(game.hitstop.active, false);

// 4. Zeitlupe als Faktor; Faktor 0 friert die Simulation ein, die Darstellung läuft weiter.
let slow = 0.5;
game.timeScales.push(() => slow);
const n1 = game.now;
step(16);
assert.equal(game.now - n1, 8);
slow = 0;
const updates = game.log.updates, visuals = game.log.visuals;
step(16);
assert.equal(game.log.updates, updates, 'kein update bei simDt = 0');
assert.equal(game.log.visuals, visuals + 1);
slow = 1;

// 5. Pause: kein update, Spieluhr steht, Effekte bekommen dt = 0, gerendert wird trotzdem.
game.paused = true;
const n2 = game.now, fx = game.log.effectDt, renders = game.log.renders;
step(16);
assert.equal(game.now, n2);
assert.equal(game.log.effectDt, fx);
assert.equal(game.log.renders, renders + 1);

// 6. Reset in Rangfolge, unabhängig von der Reihenfolge der Anmeldung.
const order: string[] = [];
game.reset.on(110, () => order.push('buffs'));
game.reset.on(40, () => { order.push('player'); game.now = 0; game.paused = false; });
game.reset.on(170, () => order.push('waves'));
game.reset.run();
assert.deepEqual(order, ['player', 'buffs', 'waves']);
assert.equal(game.now, 0);

console.log('demo ok: dt-Deckel, Hitstop, Zeitlupe, Pause und Reset-Reihenfolge geprüft');
