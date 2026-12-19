/*
 * Zustandsautomat als typisierte Übergangstabelle
 * Wozu:      Ein Datensatz durchläuft feste Zustände (hier eine Herausforderung: beantragt, wartend,
 *            aktiv, beendet, abgelaufen). Statt if-Ketten in jedem Service stehen alle erlaubten
 *            Wechsel in EINER Tabelle; alles, was dort nicht steht, ist verboten.
 * Ablauf:    1. Tabelle Status -> Ereignis -> Folgestatus als Record<Status, Partial<Record<Event, Status>>>.
 *            2. transition(status, event) schlägt nach und wirft bei unbekannter Kombination einen eigenen Fehler.
 *            3. Der Service schreibt den neuen Status mit einem bedingten Update
 *               (UPDATE ... SET status = neu WHERE id = ? AND status = alt): trifft es 0 Zeilen, war
 *               jemand anderes schneller.
 *            4. Ein Zeitgeber (Cron) löst zeitgesteuerte Ereignisse aus (Ablauf, Auto-Abbruch nach 24 h).
 * Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/(intern)/(intern), (intern);
 *            YourBrand: backend/src/modules/(intern)/(intern)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6). Im Original: NestJS, @nestjs/schedule, TypeORM.
 * Starten:   node zustandsautomat-als-uebergangstabelle.ts
 * Geprüft:   ja, am 2026-11-15 mit node zustandsautomat-als-uebergangstabelle.ts und tsc --noEmit --strict
 */

type Status = 'pending' | 'waiting' | 'active' | 'closed' | 'expired';
type Event = 'APPROVE' | 'ACCEPT' | 'EXPIRE' | 'CLOSE';

// Record<Status, …> zwingt dazu, JEDEN Status aufzuführen: kommt ein Status zum Typ dazu, bricht
// die Übersetzung hier, bis er eine Zeile hat. Endzustände stehen mit {} da, damit sichtbar ist,
// dass sie bewusst keine Ausgänge haben. Partial<…> erlaubt, pro Status nur manche Ereignisse zu nennen.
const TRANSITIONS: Record<Status, Partial<Record<Event, Status>>> = {
  pending: { APPROVE: 'waiting' },
  waiting: { ACCEPT: 'active', EXPIRE: 'expired' },
  active: { CLOSE: 'closed' },
  closed: {},
  expired: {},
};

class BadTransitionError extends Error {
  constructor(status: Status, event: Event) {
    super(`Ungültiger Übergang: ${status} + ${event}`);
    this.name = 'BadTransitionError';
  }
}

/** Rein: liefert den Folgestatus, ändert nichts. (Das Original änderte das übergebene Objekt.) */
function transition(status: Status, event: Event): Status {
  const next = TRANSITIONS[status][event];
  if (!next) throw new BadTransitionError(status, event);
  return next;
}

// ---------- Speicher: steht für die Datenbank ----------
interface Challenge {
  id: number;
  status: Status;
  createdAt: number; // Millisekunden
  endsAt: number;
}

class ChallengeStore {
  readonly rows = new Map<number, Challenge>();

  /**
   * Steht für: UPDATE challenges SET status = $next WHERE id = $id AND status = $expected
   * und liefert, ob eine Zeile getroffen wurde.
   */
  updateStatusIf(id: number, expected: Status, next: Status): boolean {
    const row = this.rows.get(id);
    if (!row || row.status !== expected) return false;
    row.status = next;
    return true;
  }
}

class ConflictError extends Error {}

// ---------- Service ----------
class ChallengeService {
  readonly store: ChallengeStore;
  constructor(store: ChallengeStore) {
    this.store = store;
  }

  /**
   * Fallstrick: Die Tabelle prüft nur die REGEL, auf einem Stand, den wir irgendwann gelesen haben.
   * Kommen zwei Anfragen gleichzeitig (Annehmen und Ablauf-Cron), lesen beide "waiting", beide
   * Übergänge sind laut Tabelle erlaubt, und der spätere Schreiber gewinnt still. Dem Original
   * (xxx) fehlte dieser Schutz. Deshalb das bedingte Update: nur wer den erwarteten Status noch
   * vorfindet, schreibt. `seen` ist der Stand, auf dem der Aufrufer entschieden hat.
   */
  apply(seen: Challenge, event: Event): Status {
    const next = transition(seen.status, event); // 1. Regel prüfen
    if (!this.store.updateStatusIf(seen.id, seen.status, next)) {
      // 2. atomar schreiben
      throw new ConflictError(`Status von ${seen.id} hat sich inzwischen geändert`); // HTTP 409
    }
    return next;
  }

  /** Vom Cron aufgerufen (im Original jede Minute bzw. alle 5 Minuten). `now` hereingereicht = testbar. */
  tick(now: number): void {
    const DAY = 24 * 60 * 60 * 1000;
    for (const row of [...this.store.rows.values()]) {
      const event: Event | null =
        row.status === 'active' && row.endsAt < now ? 'CLOSE' : row.status === 'waiting' && row.createdAt < now - DAY ? 'EXPIRE' : null;
      if (!event) continue;
      try {
        this.apply({ ...row }, event);
      } catch (e) {
        // Jemand war schneller: für den Zeitgeber kein Fehler, der nächste Lauf sieht den neuen Stand.
        if (!(e instanceof ConflictError)) throw e;
      }
    }
  }
}

// --- Demo ---
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}
function throwsA(type: new (...a: never[]) => Error, fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof type;
  }
}

check(transition('pending', 'APPROVE') === 'waiting', 'erlaubter Übergang');
check(throwsA(BadTransitionError, () => transition('pending', 'CLOSE')), 'nicht in der Tabelle = verboten');
check(throwsA(BadTransitionError, () => transition('closed', 'APPROVE')), 'Endzustand hat keine Ausgänge');

const HOUR = 60 * 60 * 1000;
const store = new ChallengeStore();
const service = new ChallengeService(store);
store.rows.set(1, { id: 1, status: 'waiting', createdAt: 0, endsAt: 48 * HOUR });
store.rows.set(2, { id: 2, status: 'active', createdAt: 0, endsAt: 2 * HOUR });
store.rows.set(3, { id: 3, status: 'waiting', createdAt: 20 * HOUR, endsAt: 99 * HOUR });

// Rennen: zwei Aufrufer haben denselben Stand "waiting" gelesen.
const seenByUser = { ...store.rows.get(1)! };
const seenByCron = { ...store.rows.get(1)! };
check(service.apply(seenByUser, 'ACCEPT') === 'active', 'der Erste gewinnt');
check(throwsA(ConflictError, () => service.apply(seenByCron, 'EXPIRE')), 'der Zweite bekommt einen Konflikt');
check(store.rows.get(1)!.status === 'active', 'nichts still überschrieben');

// Zeitgeber: Nr. 2 ist abgelaufen, Nr. 3 wartet länger als 24 h erst ab Stunde 44.
service.tick(3 * HOUR);
check(store.rows.get(2)!.status === 'closed' && store.rows.get(3)!.status === 'waiting', 'nur Fälliges');
service.tick(45 * HOUR);
check(store.rows.get(3)!.status === 'expired', 'Auto-Abbruch nach 24 h');
service.tick(45 * HOUR); // idempotent: Endzustände fasst der Zeitgeber nicht mehr an
console.log([...store.rows.values()].map((r) => `${r.id}:${r.status}`).join(' '), '\nok');
