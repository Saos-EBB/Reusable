/*
 * Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen (TypeScript-Fassung, ohne Datenbank)
 *
 * Wozu:      Wertungen (Elo/MMR) nicht bei jedem Klick ändern, sondern alle paar Minuten in einem Lauf aus
 *            den seither angefallenen Ereignissen nachrechnen. Das Wasserzeichen merkt sich, bis wohin
 *            schon gezählt wurde: nichts doppelt, nichts vergessen.
 * Ablauf:    1. Fenster (letzter Lauf, jetzt] bestimmen.
 *            2. Ereignisse im Fenster holen.
 *            3. Änderung je Spieler nach der Elo-Formel summieren, mit den Wertungen zu Beginn des Laufs.
 *            4. Gerundete Änderungen auf einmal anwenden (nie unter 0).
 *            5. Wasserzeichen auf "jetzt" setzen.
 * Herkunft:  eigenes Projekt (privat): backend/league/services.py (Python/Django-Original)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6). Diese Fassung zeigt Rechenkern und Fensterlogik im
 *            Speicher. Mit einer Datenbank müssen Schritt 1 bis 5 in EINER Transaktion laufen und die
 *            Wasserzeichen-Zeile gesperrt werden (SELECT ... FOR UPDATE), siehe die .sql-Datei daneben.
 * Starten:   node elo-aus-ereignissen-mit-wasserzeichen.ts
 * Geprüft:   ja, am 2026-11-15 mit node elo-aus-ereignissen-mit-wasserzeichen.ts und tsc --noEmit --strict
 */

type Kind = 'like' | 'superlike' | 'skip' | 'win';

// Bei kind = 'win' ist giver der Verlierer und receiver der Gewinner; so passen alle Arten in eine Form.
interface RatingEvent {
  at: number; // Zeitpunkt in Millisekunden
  giver: number;
  receiver: number;
  kind: Kind;
}

interface Config {
  k: number; // Gewicht für like/skip
  kWin: number; // Gewicht für Siege
  firstWindowMs: number; // wie weit der allererste Lauf zurückschaut
}

// Erwartungswert des Empfängers gegen den Geber (0..1); gleiche Wertung -> 0.5.
function expected(giver: number, receiver: number): number {
  return 1 / (1 + 10 ** ((giver - receiver) / 400));
}

// Reine Funktion: leicht zu testen, kein Zustand. Gerechnet wird mit den Wertungen zu BEGINN des Laufs,
// deshalb ist die Reihenfolge der Ereignisse egal (anders als beim klassischen Elo Spiel für Spiel).
function computeDeltas(events: readonly RatingEvent[], rating: ReadonlyMap<number, number>, cfg: Config): Map<number, number> {
  const delta = new Map<number, number>();
  const add = (id: number, value: number) => delta.set(id, (delta.get(id) ?? 0) + value);
  for (const ev of events) {
    const giver = rating.get(ev.giver);
    const receiver = rating.get(ev.receiver);
    if (giver === undefined || receiver === undefined) continue; // gelöschte Konten überspringen
    const e = expected(giver, receiver);
    switch (ev.kind) {
      case 'skip':
        add(ev.receiver, -cfg.k * e); // ein erwarteter Korb kostet wenig
        break;
      case 'win': {
        const gain = cfg.kWin * (1 - e); // Nullsummenspiel: der Verlierer zahlt den Gewinn
        add(ev.receiver, gain);
        add(ev.giver, -gain);
        break;
      }
      default:
        add(ev.receiver, cfg.k * (1 - e) * (ev.kind === 'superlike' ? 2 : 1));
    }
  }
  return delta;
}

class RatingJob {
  readonly ratings = new Map<number, number>();
  readonly events: RatingEvent[] = [];
  private watermark: number | null = null; // "Ereignisse bis hierher sind gezählt"
  private readonly cfg: Config;

  constructor(cfg: Config) {
    this.cfg = cfg;
  }

  // Ein Lauf; gibt zurück, wie viele Wertungen sich geändert haben.
  run(now: number): number {
    const since = this.watermark ?? now - this.cfg.firstWindowMs;
    // Zeitpunkt nicht nach dem Wasserzeichen (Uhr-Sprung, Handaufruf mit älterer Zeit): nichts rechnen. Das Wasserzeichen darf nie zurückwandern, sonst würden schon gewertete Ereignisse im nächsten Lauf noch einmal zählen.
    if (now <= since) return 0;
    // Links offen (>), rechts geschlossen (<=): ein Ereignis genau auf der Grenze gehört zu genau
    // einem Lauf. "now" wird einmal festgehalten und nicht während des Laufs neu gelesen.
    const window = this.events.filter((ev) => ev.at > since && ev.at <= now);

    let changed = 0;
    // computeDeltas ist fertig, bevor die erste Wertung geändert wird: alle Änderungen beruhen auf
    // demselben Stand.
    for (const [id, raw] of computeDeltas(window, this.ratings, this.cfg)) {
      const delta = Math.round(raw); // erst summieren, dann einmal runden
      if (delta === 0) continue;
      this.ratings.set(id, Math.max(0, (this.ratings.get(id) ?? 0) + delta));
      changed++;
    }

    // Erst NACH dem erfolgreichen Anwenden weiterschieben. Wirft der Lauf vorher, bleibt das
    // Wasserzeichen stehen und der nächste Lauf rechnet das Fenster noch einmal (in der Datenbank
    // sorgt die gemeinsame Transaktion dafür, dass dabei nichts halb geschrieben bleibt).
    this.watermark = now;
    return changed;
  }
}

// --- Demo ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const MIN = 60_000;
const t0 = Date.UTC(2026, 0, 1, 12, 0); // feste Zeiten: die Demo rechnet immer gleich
const job = new RatingJob({ k: 16, kWin: 24, firstWindowMs: 15 * MIN });
for (let id = 1; id <= 6; id++) job.ratings.set(id, 1000);
job.events.push(
  { at: t0 - 5 * MIN, giver: 2, receiver: 1, kind: 'like' },
  { at: t0 - 4 * MIN, giver: 3, receiver: 4, kind: 'skip' },
  { at: t0 - 3 * MIN, giver: 4, receiver: 2, kind: 'superlike' },
  { at: t0 - 2 * MIN, giver: 6, receiver: 5, kind: 'win' }, // 5 schlägt 6
  { at: t0, giver: 2, receiver: 3, kind: 'like' }, // genau auf der Grenze des ersten Laufs
  { at: t0 + 5 * MIN, giver: 1, receiver: 3, kind: 'like' }, // gehört erst zum nächsten Lauf
  { at: t0 - 60 * MIN, giver: 1, receiver: 6, kind: 'like' }, // vor dem ersten Fenster: zählt nie
);

check(expected(1000, 1000) === 0.5, 'gleiche Wertung');
check(16 * (1 - expected(1400, 1000)) > 16 * (1 - expected(600, 1000)), 'Zuspruch von oben zählt mehr');

check(job.run(t0) === 6, 'erster Lauf ändert sechs Wertungen');
check([1, 2, 3, 4, 5, 6].map((id) => job.ratings.get(id)).join() === '1008,1016,1008,992,1012,988', 'Wertungen nach Lauf 1');
check(job.run(t0) === 0, 'leeres Fenster: nichts doppelt');
check(job.run(t0 + 15 * MIN) === 1, 'zweites Fenster enthält nur das neue Ereignis');
check(job.run(t0 + 5 * MIN) === 0, 'älterer Zeitpunkt: Wasserzeichen wandert nicht zurück');
check(job.ratings.get(3) === 1016, 'Grenz-Ereignis nicht doppelt gezählt');

// Zehn Körbe gegen eine Wertung von 3: rechnerisch -80, die Wertung bleibt bei 0 stehen.
job.ratings.set(4, 3);
job.ratings.set(7, 0);
for (let i = 0; i < 10; i++) job.events.push({ at: t0 + 20 * MIN, giver: 7, receiver: 4, kind: 'skip' });
job.run(t0 + 30 * MIN);
check(job.ratings.get(4) === 0, 'Wertung fällt nie unter 0');
console.log('ok');
