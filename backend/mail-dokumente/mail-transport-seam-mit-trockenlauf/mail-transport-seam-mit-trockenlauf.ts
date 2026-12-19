/*
 * Mail-Transport als Naht: echter Adapter und Trockenlauf-Adapter, Auswahl an einer Stelle
 *
 * Wozu:      Code, der Mails verschickt, soll sich ohne Mailserver testen und gefahrlos ausprobieren lassen.
 *            Ein `if (dryRun)` mitten im Sendecode ist ein zweiter Adapter, getarnt als Verzweigung: nicht
 *            für sich testbar, und niemand sieht, dass es zwei Wege gibt. Stattdessen: ein Interface,
 *            zwei Adapter, die Auswahl trifft genau eine Funktion.
 * Ablauf:    1. `ComposedEmail`: die fertige Nachricht mit allem, was zum Zustellen nötig ist
 *               (Empfänger, Betreff, Text, CC, Anhänge). Der Transport schlägt nichts mehr nach.
 *            2. `MailTransport`: `draft(email)` und `send(email)`.
 *            3. Adapter: der echte (hier nur angedeutet) und `dryRunTransport`, der nur loggt. Lokal mit
 *               Empfänger und erstem Link (zum Anklicken), online nur "nicht gesendet": ein Reset-Link im Log
 *               wäre für jeden mit Log-Zugriff nutzbar.
 *            4. `defaultTransport(config)`: die EINE Stelle, die zwischen den Adaptern wählt.
 *            5. `dispatch()`: feste Folge Nachricht bauen -> zustellen -> Status weiterdrehen -> loggen.
 * Herkunft:  eigenes Projekt (privat): mail/transport.ts, lib/versand.ts, mail/gmail.ts (gmailTransport),
 *            test/transport.test.ts, test/versand.test.ts; myWebLib: skeletons/s4-community/backend/src/common/
 *            mail/mail.service.ts (logMailer: online weder Adresse noch Link)
 * Braucht:   nichts. Geprüft mit Node 22.
 * Starten:   node mail-transport-seam-mit-trockenlauf.ts
 * Geprüft:   ja, am 2026-11-15 mit `node mail-transport-seam-mit-trockenlauf.ts` und `tsc --noEmit --strict`;
 *            mit lokal/online-Unterscheidung erneut am 2026-12-02 (Node 22.23)
 *
 * Der echte Gmail-Adapter steht im Eintrag gmail-senden-und-entwurf, die Sperre gegen Doppelversand
 * im Eintrag doppelversand-sperre.
 */
import assert from 'node:assert/strict';

// ---- Die Naht --------------------------------------------------------------------------------------
export interface Attachment { filename: string; content: Buffer }

// CC und Anhänge gehören zur NACHRICHT, nicht zum Transport. Läse jeder Adapter sie selbst aus Dateien,
// könnten die Adapter auseinanderlaufen, und der Trockenlauf zeigte etwas anderes als der echte Versand.
export interface ComposedEmail {
    to: string;
    subject: string;
    text: string;
    cc?: string | null;
    attachments?: Attachment[];
}

export interface MailTransport {
    name: string;
    draft(email: ComposedEmail): Promise<void>;
    send(email: ComposedEmail): Promise<void>;
}

// ---- Adapter 1: Trockenlauf ------------------------------------------------------------------------
function line(kind: 'draft' | 'send', email: ComposedEmail): string {
    const files = email.attachments?.length ? ` (attachments: ${email.attachments.map((a) => a.filename).join(', ')})` : '';
    const cc = email.cc ? ` (cc: ${email.cc})` : '';
    return `[MAIL_DRY_RUN] ${kind} -> ${email.to} | ${email.subject}${files}${cc}`;
}

/** Für die Konsole lokal: der erste Link der Mail (Bestätigen, Passwort zurücksetzen), damit man ihn anklicken kann. */
const firstLink = (email: ComposedEmail) => email.text.match(/https?:\/\/\S+/)?.[0] ?? null;

/**
 * Stellt nichts zu. Lokal zeigt er alles, was zugestellt würde (plus den ersten Link), damit man den Lauf im
 * Terminal prüfen kann. Online (reveal: false) steht nur DASS nichts gesendet wurde im Log: weder Adresse noch
 * Link. Ein Reset- oder Bestätigungs-Link im Log wäre für jeden mit Log-Zugriff ein Generalschlüssel.
 */
export function createDryRunTransport(log: (line: string) => void = console.log, opts: { reveal?: boolean } = {}): MailTransport {
    const reveal = opts.reveal ?? true;
    const out = (kind: 'draft' | 'send', email: ComposedEmail) => {
        if (!reveal) return log(`[MAIL_DRY_RUN] ${kind}: Mail nicht gesendet (kein Mail-Zugang konfiguriert)`);
        const link = firstLink(email);
        log(line(kind, email) + (link ? ` | ${link}` : ''));
    };
    return {
        name: 'dry-run',
        async draft(email) { out('draft', email); },
        async send(email) { out('send', email); },
    };
}

// ---- Adapter 2: echt (Platzhalter) -----------------------------------------------------------------
// Kein dryRun-Zweig hier drin. Dieser Adapter stellt ausschließlich zu.
export const smtpTransport: MailTransport = {
    name: 'smtp',
    async draft() { throw new Error('not wired up in this example'); },
    async send() { throw new Error('not wired up in this example'); },
};

// ---- Die eine Stelle, die auswählt -----------------------------------------------------------------
// online: true, sobald die App nicht lokal läuft (z. B. PUBLIC_URL nicht localhost). Dann loggt der Trockenlauf
// (etwa weil der API-Key fehlt) nur noch "nicht gesendet", ohne Empfänger und Link.
export function defaultTransport(config: { mailDryRun: boolean; online?: boolean }): MailTransport {
    return config.mailDryRun ? createDryRunTransport(console.log, { reveal: !config.online }) : smtpTransport;
}

// ---- Die feste Folge -------------------------------------------------------------------------------
export interface Job {
    id: string;
    email: string;
    title: string;
    status: 'approved' | 'outbox' | 'sent';
    sentAt?: string;
    updatedAt?: string;
}

export interface Store {
    update(id: string, patch: Partial<Job>): Promise<Job>;
}

export interface DispatchOptions {
    job: Job;
    mode: 'draft' | 'send';
    store: Store;
    config: { mailDryRun: boolean };
    /** Tests reichen einen eigenen Adapter herein; ohne Angabe entscheidet die Konfiguration. */
    transport?: MailTransport;
    /** Injizierbar, weil das Bauen teuer sein kann (PDF per Browser). Tests geben eine Attrappe. */
    buildAttachments?: (job: Job) => Promise<Attachment[]>;
    now?: () => Date;
    log?: (line: string) => void;
}

// Die Statusregel wohnt an EINER Stelle statt in jedem Route-Handler:
//   Entwurf -> 'outbox', KEIN sentAt (es wurde noch nichts gesendet)
//   Senden  -> 'sent' UND sentAt
function statusPatch(mode: 'draft' | 'send', now: Date): Partial<Job> {
    if (mode === 'draft') return { status: 'outbox' };
    // Sendedatum als eigenes Feld. Aus updatedAt ableiten geht schief: das ändert sich bei jedem
    // späteren Update (z. B. wenn eine Antwort eingeht) und ist dann kein Sendedatum mehr.
    return { status: 'sent', sentAt: now.toISOString() };
}

export async function dispatch(o: DispatchOptions): Promise<Job> {
    const transport = o.transport ?? defaultTransport(o.config);
    const now = (o.now ?? (() => new Date()))();

    // 1. Nachricht vollständig bauen
    const email: ComposedEmail = {
        to: o.job.email,
        subject: `Application: ${o.job.title}`,
        text: 'Dear Sir or Madam, ...',
        cc: null,
        attachments: await (o.buildAttachments ?? (async () => []))(o.job),
    };

    // 2. Erst zustellen, DANN den Status ändern. Schlägt die Zustellung fehl, bleibt der Job unverändert
    //    und der Fehler kommt beim Aufrufer an. Umgekehrt stünde "gesendet" bei einer Mail, die nie rausging.
    if (o.mode === 'send') await transport.send(email);
    else await transport.draft(email);

    // 3. Status, 4. Protokoll
    const updated = await o.store.update(o.job.id, statusPatch(o.mode, now));
    (o.log ?? console.log)(`${now.toISOString()} ${o.mode} ${o.job.id} via ${transport.name}`);
    return updated;
}

// ---------------------------------------------------------------------------------------------
// Demo: derselbe Code mit Trockenlauf-Adapter, Aufzeichnungs-Adapter und einem, der scheitert
// ---------------------------------------------------------------------------------------------
async function demo() {
    const jobs = new Map<string, Job>([['j1', { id: 'j1', email: 'jobs@example.com', title: 'Developer', status: 'approved' }]]);
    const store: Store = {
        update: async (id, patch) => {
            const next = { ...jobs.get(id)!, ...patch, updatedAt: new Date().toISOString() };
            jobs.set(id, next);
            return next;
        },
    };
    const job = () => jobs.get('j1')!;
    const quiet = () => { };
    const config = { mailDryRun: true };
    const buildAttachments = async () => [{ filename: 'letter.pdf', content: Buffer.from('%PDF') }];

    // Auswahl
    assert.equal(defaultTransport({ mailDryRun: true }).name, 'dry-run');
    assert.equal(defaultTransport({ mailDryRun: false }).name, 'smtp');

    // Trockenlauf: nichts geht raus, die Zeile zeigt Empfänger, Betreff und Anhänge
    const lines: string[] = [];
    await dispatch({ job: job(), mode: 'draft', store, config, transport: createDryRunTransport((l) => lines.push(l)), buildAttachments, log: quiet });
    assert.equal(lines[0], '[MAIL_DRY_RUN] draft -> jobs@example.com | Application: Developer (attachments: letter.pdf)');
    assert.equal(job().status, 'outbox');
    assert.equal(job().sentAt, undefined);

    // Scheiternder Adapter: Status bleibt, Fehler kommt an
    const failing: MailTransport = { name: 'failing', draft: async () => { }, send: async () => { throw new Error('smtp down'); } };
    await assert.rejects(dispatch({ job: job(), mode: 'send', store, config, transport: failing, log: quiet }), /smtp down/);
    assert.equal(job().status, 'outbox');

    // Aufzeichnender Adapter (so sehen Tests aus): senden setzt Status UND sentAt
    const sent: ComposedEmail[] = [];
    const recording: MailTransport = { name: 'recording', draft: async () => { }, send: async (e) => { sent.push(e); } };
    const fixed = new Date('2026-01-02T03:04:05.000Z');
    await dispatch({ job: job(), mode: 'send', store, config, transport: recording, now: () => fixed, log: quiet });
    assert.equal(sent.length, 1);
    assert.equal(job().status, 'sent');
    assert.equal(job().sentAt, fixed.toISOString());
    assert.notEqual(job().updatedAt, job().sentAt);

    // Lokal: erster Link mit im Log. Online: weder Adresse noch Link.
    const reset: ComposedEmail = { to: 'person@example.org', subject: 'Passwort zurücksetzen', text: 'Klick: https://app.example/reset?token=abc123 (1 h gültig)' };
    const local: string[] = [], online: string[] = [];
    await createDryRunTransport((l) => local.push(l)).send(reset);
    await createDryRunTransport((l) => online.push(l), { reveal: false }).send(reset);
    assert.match(local[0]!, /person@example\.org .*\| https:\/\/app\.example\/reset\?token=abc123$/);
    assert.doesNotMatch(online[0]!, /person|token|https/);
    console.log('ok: Auswahl an einer Stelle, Trockenlauf loggt, Fehler lässt den Status stehen, online ohne Adresse/Link');
}

demo().catch((err) => { console.error(err); process.exit(1); });
