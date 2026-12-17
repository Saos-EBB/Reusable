/*
 * Event-Outbox: Verteiler mit LISTEN + Polling-Netz, Fan-out auf Jobs je Hörer, Dead-Queue nach N Versuchen
 *
 * Wozu:      Gegenstück zur .sql-Datei im selben Ordner. Module senden dort per sende_event() in ihrer eigenen
 *            Transaktion; dieser Verteiler macht daraus nach dem Commit je Hörer einen eigenen Job, damit ein
 *            langsamer oder kaputter Hörer die anderen nicht aufhält und jeder Hörer seine eigenen Wiederholungen hat.
 * Ablauf:    1. Eigene Verbindung als Verteiler-Rolle, LISTEN outbox. Jede Notification stößt verteilen() an;
 *               zusätzlich ein Timer (Standard 5 s), falls eine Notification verloren geht (Verbindung weg,
 *               Verteiler startet nach dem Commit).
 *            2. verteilen(): in EINER Transaktion DELETE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)
 *               RETURNING, je registriertem Hörer INSERT INTO jobs (queue 'ev.<hörer>.<event>'), COMMIT.
 *               Stürzt der Prozess dazwischen, ist beides weg und die Zeile liegt wieder in der Outbox.
 *               Läuft verteilen() schon, wird nur "nochmal" vorgemerkt statt eine zweite Runde zu starten.
 *            3. arbeiten(): je Job eine Transaktion mit SKIP LOCKED; Handler ok → Job löschen; Fehler →
 *               versuche + 1, faellig = now() + Backoff, ab maxVersuche queue = 'tot'.
 *            4. stoppen(): Timer weg, laufende Runde abwarten, Verbindungen schließen.
 * Herkunft:  Saos' eigener Code, myWebLib: packages/kernel/src/queue.ts (starteQueue, verteilen/einmal, evQueue,
 *            Dead-Letter kernel.tot). Dort legt der Verteiler pg-boss-Jobs mit boss.send(..., { db }) in derselben
 *            Transaktion an (pg-boss: MIT); hier eine einfache Jobtabelle, damit das Muster ohne pg-boss lesbar ist.
 *            Wer pg-boss nutzt: siehe backend/queues-jobs/queue-und-cron-in-postgres-pg-boss (retryLimit, deadLetter).
 * Braucht:   Node 22.18+ (führt .ts direkt aus), npm-Paket pg 8, PostgreSQL 13+ mit der .sql-Datei.
 * Starten:   als Bibliothek: const v = await starteVerteiler({ url, schema, hoerer: { lager: { 'bestellung.bezahlt': h } } })
 *            Prüfung: siehe event-outbox-praefix-pro-rolle-listen-fanout.test.ts (SNIPPET_DEMO=1, Wegwerf-Cluster)
 * Geprüft:   ja, am 2026-12-17 mit node --test event-outbox-praefix-pro-rolle-listen-fanout.test.ts
 *            (Node 26.15.0, pg 8.23.1, PostgreSQL 16.16 im Wegwerf-Container) und tsc 7.0.2 --noEmit --strict
 *
 * Fallstricke:
 *   - Mindestens einmal, nicht genau einmal: der Handler läuft, dann stirbt der Worker vor dem Commit → nochmal.
 *     event_id an den Handler geben und dort als Idempotenz-Schlüssel nutzen (backend/queues-jobs/idempotenter-queue-job).
 *   - Der Handler schreibt hier über SEINE Verbindung (Modul-Rolle), nicht über die Job-Transaktion. Darum ist
 *     "Arbeit erledigt" und "Job gelöscht" nicht atomar; pg-boss mit transactional: true löst das nur für
 *     Schreibzugriffe über dessen tx.
 *   - Für Events ohne Hörer entsteht kein Job, die Outbox-Zeile ist trotzdem weg. Wer später einen Hörer
 *     registriert, bekommt alte Events nicht nachgeliefert.
 *   - LISTEN braucht eine feste Verbindung (kein Pool-Client, der zurückgegeben wird; kein PgBouncer im
 *     Transaktionsmodus).
 */
import pg from 'pg';

export type Handler = (daten: unknown, info: { eventId: string; event: string; versuch: number }) => Promise<void>;

export interface VerteilerOptionen {
  /** Verbindung als Verteiler-Rolle (outbox_erlaube_verteiler). */
  readonly url: string;
  /** Schema, in dem outbox und jobs liegen. */
  readonly schema: string;
  /** hörendes Modul → Eventname → Handler. */
  readonly hoerer: Readonly<Record<string, Readonly<Record<string, Handler>>>>;
  /** Polling-Netz, falls eine Notification verloren geht. */
  readonly pollMs?: number;
  /** Nach so vielen Fehlversuchen kommt der Job in die Queue 'tot'. */
  readonly maxVersuche?: number;
  /** Wartezeit vor dem nächsten Versuch (versuch = 1, 2, …). */
  readonly backoffMs?: (versuch: number) => number;
  /** false: Jobs nur anlegen, nicht abarbeiten (z. B. eigener Worker-Prozess). */
  readonly worker?: boolean;
  readonly log?: (meldung: string, fehler?: unknown) => void;
}

export interface Verteiler {
  /** Verteilt, was gerade in der Outbox liegt. Liefert die Zahl der verteilten Events. */
  verteilen(): Promise<number>;
  /** Arbeitet alle fälligen Jobs einmal ab. Liefert die Zahl der bearbeiteten Jobs. */
  arbeiten(): Promise<number>;
  stoppen(): Promise<void>;
}

export const evQueue = (hoerer: string, event: string) => `ev.${hoerer}.${event}`;
export const TOT = 'tot';
const STAPEL = 100;

export async function starteVerteiler(opt: VerteilerOptionen): Promise<Verteiler> {
  const log = opt.log ?? ((m: string, e?: unknown) => console.error(m, e instanceof Error ? e.message : (e ?? '')));
  const maxVersuche = opt.maxVersuche ?? 5;
  const backoffMs = opt.backoffMs ?? ((v: number) => 1000 * 2 ** v);
  const verbinde = async () => {
    const c = new pg.Client({ connectionString: opt.url, options: `-c search_path=${opt.schema}` });
    c.on('error', (e) => log('Verbindung verloren', e));
    await c.connect();
    return c;
  };

  // event → [{ hoerer, handler }]; Queue-Name → handler
  const proEvent = new Map<string, string[]>();
  const handlerJeQueue = new Map<string, { event: string; handler: Handler }>();
  for (const [modul, events] of Object.entries(opt.hoerer)) {
    for (const [event, handler] of Object.entries(events)) {
      proEvent.set(event, [...(proEvent.get(event) ?? []), modul]);
      handlerJeQueue.set(evQueue(modul, event), { event, handler });
    }
  }

  const lauscher = await verbinde();
  let arbeiter: pg.Client;
  try {
    arbeiter = await verbinde();
  } catch (e) {
    await lauscher.end().catch(() => {});
    throw e;
  }

  async function einmalVerteilen(): Promise<number> {
    let n = 0;
    for (;;) {
      await lauscher.query('BEGIN');
      try {
        const { rows } = await lauscher.query<{ id: string; name: string; daten: unknown }>(
          `DELETE FROM outbox WHERE id IN (SELECT id FROM outbox ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
           RETURNING id, name, daten`,
          [STAPEL],
        );
        rows.sort((a, b) => Number(a.id) - Number(b.id)); // RETURNING hat keine feste Reihenfolge
        for (const r of rows) {
          for (const h of proEvent.get(r.name) ?? []) {
            await lauscher.query(
              `INSERT INTO jobs (queue, event_id, daten) VALUES ($1, $2, $3::jsonb) ON CONFLICT (event_id, queue) DO NOTHING`,
              [evQueue(h, r.name), r.id, JSON.stringify(r.daten)],
            );
          }
        }
        await lauscher.query('COMMIT');
        n += rows.length;
        if (rows.length < STAPEL) return n;
      } catch (e) {
        await lauscher.query('ROLLBACK').catch(() => {});
        throw e;
      }
    }
  }

  // Höchstens eine Runde gleichzeitig; Anstöße während einer Runde lösen genau eine weitere aus.
  let laeuft: Promise<number> | undefined;
  let nochmal = false;
  let gestoppt = false;
  function verteilen(): Promise<number> {
    if (laeuft) { nochmal = true; return laeuft; }
    laeuft = (async () => {
      let summe = 0;
      do { nochmal = false; summe += await einmalVerteilen(); } while (nochmal && !gestoppt);
      return summe;
    })().finally(() => { laeuft = undefined; });
    return laeuft;
  }

  async function einenJob(): Promise<boolean> {
    await arbeiter.query('BEGIN');
    try {
      const { rows } = await arbeiter.query<{ id: string; queue: string; event_id: string; daten: unknown; versuche: number }>(
        `SELECT id, queue, event_id, daten, versuche FROM jobs
          WHERE queue <> $1 AND faellig <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [TOT],
      );
      const j = rows[0];
      if (!j) { await arbeiter.query('COMMIT'); return false; }
      const ziel = handlerJeQueue.get(j.queue);
      try {
        if (!ziel) throw new Error(`kein Handler für ${j.queue}`);
        await ziel.handler(j.daten, { eventId: j.event_id, event: ziel.event, versuch: j.versuche + 1 });
        await arbeiter.query('DELETE FROM jobs WHERE id = $1', [j.id]);
      } catch (e) {
        const versuche = j.versuche + 1;
        const tot = versuche >= maxVersuche;
        // Nur Fehlertyp und gekürzte Meldung speichern: Meldungen enthalten oft Daten aus dem Event.
        const fehler = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : 'unbekannt';
        await arbeiter.query(
          `UPDATE jobs SET versuche = $2, fehler = $3,
                  faellig = now() + make_interval(secs => $4::double precision / 1000),
                  queue_vorher = CASE WHEN $5 THEN queue END,
                  queue = CASE WHEN $5 THEN $6 ELSE queue END
            WHERE id = $1`,
          [j.id, versuche, fehler, backoffMs(versuche), tot, TOT],
        );
        if (tot) log(`Job ${j.id} (${j.queue}) nach ${versuche} Versuchen in '${TOT}'`);
      }
      await arbeiter.query('COMMIT');
      return true;
    } catch (e) {
      await arbeiter.query('ROLLBACK').catch(() => {});
      throw e;
    }
  }

  let arbeitetGerade: Promise<number> | undefined;
  function arbeiten(): Promise<number> {
    arbeitetGerade ??= (async () => {
      let n = 0;
      while (!gestoppt && await einenJob()) n++;
      return n;
    })().finally(() => { arbeitetGerade = undefined; });
    return arbeitetGerade;
  }

  const anstossen = () => {
    verteilen()
      .then(() => (opt.worker === false || gestoppt ? 0 : arbeiten()))
      .catch((e: unknown) => log('Outbox verteilen/arbeiten', e));
  };

  await lauscher.query('LISTEN outbox');
  lauscher.on('notification', anstossen);
  const timer = setInterval(anstossen, opt.pollMs ?? 5_000);
  timer.unref();
  anstossen(); // was vor dem Start liegen blieb

  return {
    verteilen,
    arbeiten,
    async stoppen() {
      gestoppt = true;
      clearInterval(timer);
      lauscher.removeListener('notification', anstossen);
      await laeuft?.catch(() => 0);
      await arbeitetGerade?.catch(() => 0);
      await Promise.all([lauscher.end().catch(() => {}), arbeiter.end().catch(() => {})]);
    },
  };
}
