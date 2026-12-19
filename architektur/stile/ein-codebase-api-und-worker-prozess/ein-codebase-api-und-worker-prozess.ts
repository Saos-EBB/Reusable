/*
 * Ein Codebase, zwei Prozesse: API reiht ein, Worker verarbeitet (BullMQ, ohne Framework)
 * Wozu:      Langsame Arbeit (PDF bauen, Mail senden) soll nicht im Request laufen. Die API legt nur
 *            einen Job in eine Redis-Queue; ein zweiter Prozess aus DEMSELBEN Code arbeitet sie ab.
 *            Diese Datei zeigt das Muster lauffähig in klein; die Erklärung der Architektur steht in
 *            ein-codebase-api-und-worker-prozess.md daneben.
 * Ablauf:    1. Gemeinsamer Teil (queue): Name, Verbindung, Prefix, Standard-Job-Optionen, Job-Typ.
 *            2. Rolle "api": erzeugt nur eine Queue und ruft add(). Kein Worker-Objekt in diesem Prozess.
 *            3. Rolle "worker": erzeugt nur den Worker (Processor), loggt Fehlschläge, fährt bei SIGTERM
 *               sauber herunter.
 *            4. Derselbe Code, anderer Startbefehl: `node datei.ts worker` gegenüber `node datei.ts demo`.
 * Herkunft:  eigenes Projekt (privat): backend/src/worker.ts, worker.module.ts, common/queue/queue.module.ts,
 *            queue.constants.ts, modules/core/shop/shop-invoice.service.ts, deploy/compose.yml;
 *            YourBrand: backend/src/worker.ts, worker.module.ts (dort mit NestJS und @nestjs/bullmq)
 * Braucht:   Node 22, bullmq 6.7.6 + ioredis 6.0.0 (bullmq lädt ioredis seit Version 6 nur noch optional),
 *            @types/node für tsc, Redis 7 auf REDIS_PORT (Vorgabe 6379)
 * Starten:   npm i bullmq ioredis && redis-server --port 6379 &   dann: node ein-codebase-api-und-worker-prozess.ts demo
 * Geprüft:   ja, am 2026-11-15 mit redis-server --port 6391 und REDIS_PORT=6391 node ein-codebase-api-und-worker-prozess.ts demo
 *            (in einem Temp-Ordner mit installiertem bullmq/ioredis), dazu tsc --noEmit --strict --types node
 */
import { spawn } from 'node:child_process';
import { Queue, QueueEvents, Worker } from 'bullmq';
import type { ConnectionOptions, JobsOptions } from 'bullmq';

// ===================== gemeinsamer Teil (im Projekt: common/queue/) =====================
const INVOICE_QUEUE = 'invoice';

// BullMQ verbietet den ioredis-`keyPrefix` auf seiner Verbindung und bringt ein eigenes `prefix` mit.
// Ein Prefix pro Anwendung hält mehrere Projekte auf demselben Redis auseinander.
const QUEUE_PREFIX = 'demo:bull';

const connection: ConnectionOptions = {
  host: process.env.REDIS_HOST ?? '127.0.0.1',
  port: Number(process.env.REDIS_PORT ?? 6379),
  // Pflicht für BullMQ: der Worker wartet mit blockierenden Befehlen auf Jobs, die dürfen nicht nach
  // n Wiederholungen abbrechen. Deshalb nie den normalen Redis-Client der Anwendung (Cache, Sessions)
  // wiederverwenden, sondern eine eigene Verbindung geben.
  maxRetriesPerRequest: null,
};

// Für alle Queues gleich: 3 Versuche mit wachsender Pause, damit sich ein kurzer Ausfall (DB, Mail)
// von selbst erledigt. removeOn…: ohne Obergrenze bleibt jeder Job für immer in Redis liegen.
const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 200 }, // im Original 1000 ms; hier kurz, damit die Demo schnell ist
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 500 },
};

// Der Job trägt nur IDs. Der Worker liest den aktuellen Stand selbst aus der DB; so veraltet nichts
// in der Queue, und es liegen keine Kundendaten in Redis.
interface InvoiceJob {
  orderId: number;
}

const queueOptions = { connection, prefix: QUEUE_PREFIX };

// ===================== Rolle API (im Projekt: main.ts + Service mit @InjectQueue) =====================
function createApi() {
  const queue = new Queue<InvoiceJob>(INVOICE_QUEUE, { ...queueOptions, defaultJobOptions: DEFAULT_JOB_OPTIONS });
  return {
    queue,
    /** Aufgerufen nach "Bestellung angenommen". Darf die eigentliche Aktion nie scheitern lassen. */
    async enqueueInvoice(orderId: number) {
      try {
        // jobId macht das Einreihen idempotent: ein zweites add() mit derselben ID legt keinen zweiten Job an.
        return await queue.add('invoice', { orderId }, { jobId: `invoice-${orderId}` });
      } catch (err) {
        // Redis weg: loggen, nicht werfen. Das Geld ist schon geflossen; der Beleg lässt sich nachholen.
        console.error(`[api] Beleg für ${orderId} nicht eingereiht:`, err);
        return null;
      }
    },
  };
}

// ===================== Rolle Worker (im Projekt: worker.ts + WorkerModule + Processor) =====================
function runWorker(): void {
  // Nur DIESER Prozess erzeugt ein Worker-Objekt. Würde die API denselben Code mitladen (in NestJS:
  // der Worker bootet das AppModule statt eines eigenen WorkerModule), zögen beide Prozesse Jobs.
  const worker = new Worker<InvoiceJob, string>(
    INVOICE_QUEUE,
    async (job) => {
      // Der Processor muss idempotent sein: nach einem Fehler läuft die GANZE Funktion noch einmal.
      if (job.data.orderId === 2 && job.attemptsMade === 0) throw new Error('Mailserver kurz nicht erreichbar');
      return `invoice-${job.data.orderId}.pdf`;
    },
    queueOptions,
  );

  // BullMQ meldet Fehlschläge nicht von selbst; ohne diesen Listener scheitern Jobs lautlos.
  worker.on('failed', (job, err) => {
    console.error(`[worker] Job ${job?.id} fehlgeschlagen (Versuch ${job?.attemptsMade}): ${err.message}`);
  });
  // Ohne 'error'-Listener beendet ein Verbindungsfehler den Prozess als unbehandeltes Ereignis.
  worker.on('error', (err) => console.error('[worker] Verbindungsfehler:', err.message));

  // Sauber herunterfahren: close() wartet, bis der laufende Job fertig ist. Docker schickt SIGTERM
  // und nach 10 s SIGKILL. (In NestJS erledigt das app.enableShutdownHooks().)
  const stop = async () => {
    await worker.close();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  console.log('[worker] gestartet, wartet auf Jobs');
}

// ===================== Demo: dieser Prozess spielt die API und startet den Worker als Kindprozess =====================
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

async function runDemo(): Promise<void> {
  const api = createApi();
  await api.queue.obliterate({ force: true }); // Reste eines früheren Laufs entfernen (nur in der Demo!)
  const events = new QueueEvents(INVOICE_QUEUE, queueOptions);
  await events.waitUntilReady();

  // Erst einreihen, dann den Worker starten: die Jobs warten in Redis. API und Worker müssen nicht
  // gleichzeitig laufen; das ist der Punkt der Trennung.
  const first = await api.enqueueInvoice(1);
  const second = await api.enqueueInvoice(2);
  const duplicate = await api.enqueueInvoice(1);
  check(first !== null && second !== null && duplicate !== null, 'eingereiht');
  check((await api.queue.getJobCounts('waiting')).waiting === 2, 'jobId verhindert das Duplikat');

  // Derselbe Code, anderer Startbefehl.
  const child = spawn(process.execPath, [process.argv[1]!, 'worker'], { stdio: 'inherit' });

  const results = await Promise.all([first, second].map((job) => job.waitUntilFinished(events, 15_000)));
  check(results.join() === 'invoice-1.pdf,invoice-2.pdf', `Ergebnisse: ${results.join()}`);
  const retried = await api.queue.getJob(second.id!);
  check(retried?.attemptsMade === 2, `zweiter Job brauchte zwei Versuche, war: ${retried?.attemptsMade}`);

  child.kill('SIGTERM');
  const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
  check(exitCode === 0, 'Worker fährt bei SIGTERM sauber herunter');

  await api.queue.obliterate({ force: true });
  await events.close();
  await api.queue.close();
  console.log('ok');
}

// Einstieg: die Rolle kommt aus dem Startbefehl (im Projekt: zwei Einstiegsdateien main.ts und worker.ts).
const role = process.argv[2];
if (role === 'worker') {
  runWorker();
} else if (role === 'demo') {
  // Start scheitert (Redis weg): laut abbrechen statt halb zu laufen.
  runDemo().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  console.error('Aufruf: node ein-codebase-api-und-worker-prozess.ts demo|worker');
  process.exit(2);
}
