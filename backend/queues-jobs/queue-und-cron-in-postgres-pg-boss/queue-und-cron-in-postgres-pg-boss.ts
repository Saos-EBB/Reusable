/*
 * Queue und Cron ohne Redis: pg-boss in derselben Postgres-Datenbank wie die App
 *
 * Wozu:      Hintergrund-Jobs (Rechnung erzeugen, Mail senden, nachts aufräumen) brauchen eine Queue mit
 *            Wiederholung bei Fehlern und einen Zeitplan. BullMQ braucht dafür Redis, also einen
 *            zusätzlichen Container pro Mandant. pg-boss legt die Jobs in Postgres ab (SKIP LOCKED) und
 *            kann auch Cron; der Stack bleibt Postgres + App + Caddy.
 * Ablauf:    1. boss.start() legt beim ersten Mal das Schema `pgboss` an (eigene Migrationen).
 *            2. Queues ausdrücklich anlegen, vor send/work/schedule. Tote Jobs landen nach den
 *               Wiederholungen in einer eigenen Dead-Letter-Queue statt still zu verschwinden.
 *            3. Doppelte Aufträge: Queue mit policy 'short' + singletonKey = fachliche ID (z. B. Bestellung).
 *               Dann liegt pro Bestellung höchstens EIN wartender Job in der Queue.
 *            4. Worker mit `transactional: true`: was der Handler über `tx` schreibt, wird zusammen mit
 *               „Job erledigt“ committet. Wirft er, ist beides weg und der Retry beginnt sauber.
 *            5. Cron: schedule() mit Zeitzone Europe/Vienna, missed: 'once' holt nach einem Ausfall
 *               genau einen Lauf nach statt viele.
 *            6. Beim Herunterfahren boss.stop(): laufende Jobs dürfen fertig werden.
 * Herkunft:  pg-boss (timgit/pg-boss, MIT) 12.41.0, Typen aus dist/types.d.ts (QueuePolicy, WorkOptions
 *            transactional, ScheduleOptions tz/missed). Ersetzt BullMQ/Redis aus eigenes Projekt (privat) und YourBrand
 *            (shop-invoice.processor.ts, @Cron in admin/payment). Eigene Datei.
 * Braucht:   npm i pg-boss@12 (Selbsttest zusätzlich pg), PostgreSQL 13+, Node 22.12+
 * Starten:   DATABASE_URL=postgres://user@host/db npx tsx queue-und-cron-in-postgres-pg-boss.ts
 *            (Selbsttest mit eigener Tabelle `rechnungen`, räumt am Ende das Schema pgboss nicht ab)
 * Geprüft:   ja, am 2026-12-07 mit PostgreSQL 16 über Unix-Socket, pg-boss 12.41.0, Node 22.23, npx tsx;
 *            dazu tsc --noEmit --strict.
 *
 * Fallstricke:
 *   - Ein Job kann trotzdem zweimal laufen (Worker stirbt nach der Arbeit, vor dem Commit). Was nach
 *     außen geht (Mail, Zahlung), braucht eine eigene Sperre: siehe idempotenter-queue-job und
 *     doppelversand-sperre. `transactional` schützt nur, was über `tx` in DIESELBE Datenbank geht.
 *   - singletonKey wirkt nur mit einer passenden policy ('short', 'singleton', 'stately', 'exclusive').
 *     Auf einer 'standard'-Queue entstehen trotz gleichem Key zwei Jobs (im Selbsttest geprüft).
 *   - Cron-Ausdrücke ohne tz laufen in UTC: 03:00 wäre im Winter 04:00 in Wien.
 *   - Die App-Rolle braucht CREATE auf der Datenbank beim ersten start() (Schema anlegen). Wer das nicht
 *     will: einmal mit Admin-Rolle starten, danach mit migrate: false.
 *   - Der Handler bekommt ein Array (Batch), auch wenn batchSize 1 ist.
 */
import { PgBoss } from 'pg-boss';
import pg from 'pg';

export const Q = {
  rechnung: 'rechnung-erzeugen',
  rechnungTot: 'rechnung-tot',
  aufraeumen: 'nachts-aufraeumen',
} as const;

export async function richteQueuesEin(boss: PgBoss) {
  await boss.createQueue(Q.rechnungTot);
  await boss.createQueue(Q.rechnung, {
    policy: 'short', // höchstens ein WARTENDER Job pro singletonKey
    retryLimit: 3,
    retryDelay: 5,
    retryBackoff: true, // 5 s, 10 s, 20 s …
    deadLetter: Q.rechnungTot,
  });
  await boss.createQueue(Q.aufraeumen, { policy: 'stately' }); // nie zwei Aufräumläufe gleichzeitig
  await boss.schedule(Q.aufraeumen, '0 3 * * *', null, { tz: 'Europe/Vienna', missed: 'once' });
}

export const bestelleRechnung = (boss: PgBoss, bestellungId: string) =>
  boss.send(Q.rechnung, { bestellungId }, { singletonKey: bestellungId });

export async function starteWorker(boss: PgBoss, vorDemCommit?: () => void) {
  // Dritter Typ-Parameter nötig: sonst kennt TS `transactional` nicht und erwartet einen Handler ohne tx.
  await boss.work<{ bestellungId: string }, void, { transactional: true }>(Q.rechnung, { transactional: true }, async (jobs, tx) => {
    for (const job of jobs) {
      // Schon erledigt? Dann nichts tun (zweite Sicherung neben dem UNIQUE in der Tabelle).
      const da = await tx.executeSql('SELECT 1 FROM rechnungen WHERE bestellung_id = $1', [job.data.bestellungId]);
      if (da.rows.length) continue;
      await tx.executeSql('INSERT INTO rechnungen (bestellung_id) VALUES ($1)', [job.data.bestellungId]);
      vorDemCommit?.(); // Selbsttest: hier einen Absturz simulieren
    }
  });
  await boss.work(Q.aufraeumen, async () => {
    // z. B. abgelaufene Sessions und Einmal-Tokens löschen
  });
}

// ---- Selbsttest ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL fehlt');
  const sql = new pg.Client({ connectionString: url });
  await sql.connect();
  await sql.query('DROP TABLE IF EXISTS rechnungen; CREATE TABLE rechnungen (bestellung_id text PRIMARY KEY)');

  const boss = new PgBoss(url);
  boss.on('error', e => console.error('pg-boss:', e));
  await boss.start();
  await richteQueuesEin(boss);

  // 1. Doppelt bestellt → nur ein Job (policy 'short' + singletonKey)
  const a = await bestelleRechnung(boss, 'B-1');
  const b = await bestelleRechnung(boss, 'B-1');
  console.log('Job-IDs B-1:', a, b);
  if (!a || b !== null) throw new Error('Doppel nicht abgefangen');

  // Gegenprobe: auf einer 'standard'-Queue entstehen trotz gleichem Key zwei Jobs
  await boss.createQueue('gegenprobe');
  const c1 = await boss.send('gegenprobe', {}, { singletonKey: 'x' });
  const c2 = await boss.send('gegenprobe', {}, { singletonKey: 'x' });
  console.log('standard-Queue, gleicher Key:', c1, c2);

  // 2. Erster Versuch stürzt nach dem INSERT ab → Rollback, Retry schreibt genau eine Zeile
  let versuche = 0;
  await starteWorker(boss, () => {
    versuche++;
    if (versuche === 1) throw new Error('simulierter Absturz vor dem Commit');
  });
  const bis = Date.now() + 30_000;
  while (Date.now() < bis) {
    const { rows } = await sql.query('SELECT count(*)::int AS n FROM rechnungen');
    if (rows[0].n === 1 && versuche >= 2) break;
    await new Promise(r => setTimeout(r, 500));
  }
  const { rows } = await sql.query('SELECT count(*)::int AS n FROM rechnungen');
  console.log('Versuche:', versuche, 'Rechnungen:', rows[0].n);
  if (versuche < 2 || rows[0].n !== 1) throw new Error('Retry/Transaktion nicht wie erwartet');

  // 3. Zeitplan ist eingetragen
  const plaene = await boss.getSchedules();
  console.log('Zeitpläne:', plaene.map(p => `${p.name} ${p.cron} ${p.options?.tz ?? ''}`));
  if (!plaene.some(p => p.name === Q.aufraeumen && p.cron === '0 3 * * *')) throw new Error('Zeitplan fehlt');

  await boss.stop({ graceful: true });
  await sql.end();
  console.log('ok');
}
