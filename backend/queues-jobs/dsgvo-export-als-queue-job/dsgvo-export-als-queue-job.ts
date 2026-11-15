/*
 * DSGVO-Datenexport als Hintergrund-Job mit PDF per Mail
 *
 * Wozu:      Ein Datenexport braucht viele Abfragen und baut ein PDF. Läuft das im Request, blockiert es
 *            den Event-Loop für alle anderen. Der Request prüft deshalb nur die Sperrfrist (einmal pro
 *            30 Tage) und reiht einen Job ein; ein Worker macht die Arbeit und schickt das PDF per Mail.
 * Ablauf:    1. Request: Sperrfrist prüfen (billig, soll schnell ablehnen), sonst Job einreihen, 202 antworten.
 *            2. Worker: Daten sammeln, PDF bauen, als Mail-ANHANG schicken.
 *            3. Erst NACH erfolgreichem Versand den Zeitstempel `lastExportAt` setzen.
 * Herkunft:  YourBrand: backend/src/modules/core/gdpr/gdpr.service.ts,
 *            backend/src/modules/core/gdpr/gdpr-export.processor.ts, backend/docs/architecture.md
 * Braucht:   bullmq 5.81 (npm i bullmq@5, bringt ioredis mit; bullmq 6 lädt ioredis nicht mehr selbst und
 *            will in reinem ESM einen fertigen Redis-Client übergeben bekommen), Redis 7.
 *            Im Original zusätzlich pdfkit und ein Mail-Dienst (Resend); beides ist hier durch kleine
 *            Platzhalter ersetzt, damit das Muster sichtbar bleibt.
 * Starten:   redis-server --port 6390 &   dann   REDIS_PORT=6390 node dsgvo-export-als-queue-job.ts
 * Geprüft:   ja, am 2026-11-15 mit REDIS_PORT=6390 node dsgvo-export-als-queue-job.ts (bullmq 5.81.5, Redis 7.0)
 *
 * Fallstricke:
 * - Zeitstempel erst nach Erfolg setzen. Setzt ihn schon der Request, verbraucht ein fehlgeschlagener
 *   Job das 30-Tage-Fenster und der Nutzer bekommt einen Monat lang nichts.
 * - Folge davon: zwischen Einreihen und Versand ist die Frist noch offen, ein zweiter Klick würde einen
 *   zweiten Job einreihen. Dagegen hilft eine feste jobId pro Nutzer (BullMQ ignoriert ein add() mit
 *   einer jobId, die noch existiert). Dazu removeOnComplete/removeOnFail, sonst blockiert der alte,
 *   fertige Job die jobId auch nach 30 Tagen noch. Das Original hatte diese Absicherung nicht.
 * - PDF als Anhang statt als Link auf einen Object-Storage: der Bucket im Projekt war öffentlich lesbar,
 *   ein Link auf eine Datei mit personenbezogenen Daten wäre ein Datenleck gewesen.
 * - Der Worker gehört in einen eigenen Prozess (gleiche Codebasis, zweite Rolle). Hier läuft er nur
 *   für die Demo im selben Prozess.
 */
import assert from 'node:assert/strict';
import { Queue, Worker, type Job } from 'bullmq';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const QUEUE_NAME = 'gdpr-export-demo';
const connection = { host: '127.0.0.1', port: Number(process.env.REDIS_PORT ?? 6379) };

// --- Platzhalter für Datenbank, PDF und Mail -------------------------------------------------

interface User { id: string; email: string; lastExportAt: Date | null }
const users = new Map<string, User>(); // steht für die users-Tabelle

interface Mailer { sendWithAttachment(to: string, filename: string, file: Buffer): Promise<void> }

// Im Original: ~15 Abfragen parallel (Promise.all) und ~300 Zeilen pdfkit-Layout.
async function buildExportPdf(user: User): Promise<Buffer> {
    return Buffer.from(`%PDF-1.4 Datenauskunft für ${user.id}`);
}

export class TooSoonError extends Error {
    readonly nextAllowed: Date;
    constructor(nextAllowed: Date) {
        super(`Datenexport erst wieder möglich ab ${nextAllowed.toISOString().slice(0, 10)}`);
        this.nextAllowed = nextAllowed;
    }
}

// --- 1. Request-Seite: nur prüfen und einreihen ----------------------------------------------

export async function requestExport(queue: Queue, userId: string, now = new Date()): Promise<void> {
    const user = users.get(userId);
    if (!user) throw new Error('Nutzer fehlt');
    if (user.lastExportAt && now.getTime() - user.lastExportAt.getTime() < THIRTY_DAYS_MS) {
        throw new TooSoonError(new Date(user.lastExportAt.getTime() + THIRTY_DAYS_MS)); // → HTTP 403/429
    }
    await queue.add('generate-export', { userId }, {
        jobId: `gdpr-export-${userId}`, // Doppelklick-Schutz; ':' ist in eigenen jobIds nicht erlaubt
        attempts: 3,
        backoff: { type: 'fixed', delay: 200 }, // in echt eher exponentiell mit Sekunden/Minuten
        removeOnComplete: true,
        removeOnFail: true,
    });
}

// --- 2. Worker-Seite: die eigentliche Arbeit --------------------------------------------------

export function createExportProcessor(mailer: Mailer) {
    return async (job: Job<{ userId: string }>): Promise<void> => {
        const user = users.get(job.data.userId);
        if (!user) return; // inzwischen gelöscht: nichts zu tun, kein Retry nötig
        const pdf = await buildExportPdf(user);
        // Wirft der Versand, wiederholt BullMQ den ganzen Job. Das ist hier harmlos, weil bis zu
        // dieser Stelle nichts geschrieben wurde.
        await mailer.sendWithAttachment(user.email, 'datenauskunft.pdf', pdf);
        // 3. Erst jetzt gilt der Export als erledigt.
        user.lastExportAt = new Date();
    };
}

// --- Demo -------------------------------------------------------------------------------------

async function demo(): Promise<void> {
    users.set('u1', { id: 'u1', email: 'user@example.com', lastExportAt: null });
    const queue = new Queue(QUEUE_NAME, { connection });
    await queue.obliterate({ force: true }); // Reste eines früheren Demo-Laufs entfernen

    // Mail-Dienst, der beim ersten Versuch ausfällt
    const sent: { to: string; bytes: number }[] = [];
    let calls = 0;
    const mailer: Mailer = {
        async sendWithAttachment(to, _filename, file) {
            if (++calls === 1) throw new Error('Mail-Dienst nicht erreichbar');
            sent.push({ to, bytes: file.length });
        },
    };

    const worker = new Worker(QUEUE_NAME, createExportProcessor(mailer), { connection });
    const firstFailure = new Promise<void>((resolve) => worker.once('failed', () => resolve()));
    const completed = new Promise<void>((resolve) => worker.once('completed', () => resolve()));

    await requestExport(queue, 'u1');
    await requestExport(queue, 'u1'); // Doppelklick: gleiche jobId, wird nicht doppelt eingereiht
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
    assert.equal(counts.waiting + counts.active + counts.delayed, 1, 'genau ein Job trotz Doppelklick');

    await firstFailure;
    assert.equal(users.get('u1')!.lastExportAt, null, 'fehlgeschlagener Versuch verbraucht das Fenster nicht');

    await completed;
    assert.equal(sent.length, 1, 'genau eine Mail');
    assert.ok(users.get('u1')!.lastExportAt instanceof Date, 'Zeitstempel erst nach Erfolg');

    await assert.rejects(() => requestExport(queue, 'u1'), TooSoonError, 'zweiter Export innerhalb der Frist');
    const later = new Date(Date.now() + THIRTY_DAYS_MS + 1000);
    await requestExport(queue, 'u1', later); // nach 30 Tagen wieder erlaubt, jobId ist wieder frei

    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    console.log('ok: Export lief im Worker, Mail nach Retry genau einmal, Sperrfrist greift erst nach Erfolg');
}

await demo();
