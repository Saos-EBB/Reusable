/*
 * Gmail: senden per nodemailer, Entwurf per IMAP-APPEND
 *
 * Wozu:      Ein Programm soll über das eigene Gmail-Konto Mails verschicken ODER sie nur als Entwurf
 *            ablegen, damit ein Mensch sie in Gmail prüft und selbst abschickt. Für Entwürfe gibt es
 *            kein SMTP-Kommando; man hängt die fertige Nachricht per IMAP in den Entwürfe-Ordner.
 * Ablauf:    1. Zugangsdaten früh prüfen (GMAIL_USER + App-Passwort), nicht erst nach einem langen Lauf.
 *            2. Senden: nodemailer mit `service: 'gmail'`.
 *            3. Entwurf: rohe MIME-Nachricht mit nodemailers MailComposer bauen (kann multipart mit
 *               Anhängen), per IMAP `APPEND` nach "[Gmail]/Drafts" mit Flag \Draft.
 *            4. `withImapClient` kapselt connect/logout; logout im finally.
 * Herkunft:  eigenes Projekt (privat): mail/gmail.ts (requireGmailCredentials, withImapClient, buildRawMessage,
 *            gmailTransport, composeFollowUp); einfaches Senden mit Anhang auch in eigenes Projekt (privat): web/api/_mail.js
 * Braucht:   nodemailer 10, imapflow 2 (npm i nodemailer imapflow; für tsc zusätzlich @types/nodemailer).
 *            Gmail-Konto mit 2-Faktor-Anmeldung und einem App-Passwort (Google-Konto > Sicherheit >
 *            App-Passwörter); das normale Passwort funktioniert nicht. Env: GMAIL_USER, GMAIL_APP_PASSWORD.
 * Starten:   node gmail-senden-und-entwurf.ts
 *            (Demo ohne Netz: baut die MIME-Nachricht und prüft die Zugangsdaten-Prüfung.)
 * Geprüft:   nein, nur Demo ohne Netz ausgeführt (am 2026-11-15, `node gmail-senden-und-entwurf.ts`, MIME-Bau
 *            und Fehlermeldung) und `tsc --noEmit --strict`; senden und Entwurf nicht gegen Gmail geprüft
 *            (kein Konto in der Prüfumgebung)
 */
import assert from 'node:assert/strict';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
// Nicht in der nodemailer-Doku, aber öffentlich importierbar und seit Jahren stabil. Dieselbe Klasse baut
// intern auch die Nachricht für sendMail, Entwurf und gesendete Mail sehen also gleich aus.
import MailComposer from 'nodemailer/lib/mail-composer/index.js';

export interface ComposedEmail {
    to: string;
    subject: string;
    text: string;
    cc?: string | null;
    attachments?: { filename: string; content: Buffer | string }[];
}

/** Wirft mit klarer Meldung. Am Anfang eines Laufs aufrufen, nicht erst beim ersten Versand. */
export function requireGmailCredentials(env: NodeJS.ProcessEnv = process.env): { user: string; pass: string } {
    const user = env.GMAIL_USER;
    const pass = env.GMAIL_APP_PASSWORD;
    if (!user || !pass) throw new Error('GMAIL_USER / GMAIL_APP_PASSWORD missing in environment');
    return { user, pass };
}

/** connect/logout an genau einer Stelle. Ohne logout im finally bleiben bei Fehlern Verbindungen offen,
 *  und Gmail begrenzt gleichzeitige IMAP-Verbindungen pro Konto (15). */
export async function withImapClient<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const { user, pass } = requireGmailCredentials();
    const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false });
    await client.connect();
    try {
        return await fn(client);
    } finally {
        await client.logout();
    }
}

/** Fertige RFC-822-Nachricht als Buffer. Von Hand geht das nur für reinen Text gut; sobald ein Anhang
 *  dazukommt, braucht es multipart/mixed, Base64 und korrekt kodierte Kopfzeilen (Umlaute im Betreff). */
export function buildRawMessage(from: string, email: ComposedEmail): Promise<Buffer> {
    const mail = new MailComposer({
        from,
        to: email.to,
        cc: email.cc ?? undefined,
        subject: email.subject,
        text: email.text,
        attachments: email.attachments ?? [],
    });
    return mail.compile().build();
}

export async function sendMail(email: ComposedEmail): Promise<void> {
    const { user, pass } = requireGmailCredentials();
    // 'gmail' ist ein eingebautes Kürzel für smtp.gmail.com:465 mit TLS.
    const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
    await transporter.sendMail({
        from: user, // Gmail ersetzt einen fremden Absender ohnehin durch das Konto
        to: email.to,
        cc: email.cc ?? undefined,
        subject: email.subject,
        text: email.text,
        attachments: email.attachments ?? [],
    });
}

export async function createDraft(email: ComposedEmail): Promise<void> {
    const { user } = requireGmailCredentials();
    const raw = await buildRawMessage(user, email); // vor dem Verbinden bauen: Fehler hier kosten keine Verbindung
    await withImapClient(async (client) => {
        // Der Ordnername hängt von der Kontosprache ab ("[Gmail]/Drafts", "[Gmail]/Entwürfe", ...).
        // Darum über das SPECIAL-USE-Flag \Drafts suchen; der feste Name ist nur Notnagel.
        // (Im Projekt stand der englische Name fest im Code, das ging nur mit englischem Konto.)
        const boxes = await client.list();
        const drafts = boxes.find((b) => b.specialUse === '\\Drafts')?.path ?? '[Gmail]/Drafts';
        // Ohne das Flag \Draft liegt die Nachricht zwar im Ordner, Gmail zeigt aber keinen "Senden"-Knopf.
        await client.append(drafts, raw, ['\\Draft']);
    });
}

/** Nachfass-Mail: Betreff ABSICHTLICH identisch mit dem der ersten Mail. So landet sie beim Empfänger
 *  und im eigenen Postfach im selben Thread, und wer Antworten später über den Betreff ("Re: ...") einem
 *  Vorgang zuordnet, findet auch die Antwort auf den Nachfass. */
export function composeFollowUp(original: { to: string; subject: string; sentAt?: string }, signature: string): ComposedEmail {
    // Ohne bekanntes Sendedatum bleibt der Satz datumslos, statt ein Datum zu erfinden.
    const date = original.sentAt
        ? ` am ${new Date(original.sentAt).toLocaleDateString('de-AT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Vienna' })}`
        : '';
    return {
        to: original.to,
        subject: original.subject,
        text: [
            'Sehr geehrte Damen und Herren,',
            '',
            `ich habe Ihnen${date} geschrieben und möchte nachfragen, ob meine Nachricht angekommen ist.`,
            '',
            'Mit freundlichen Grüßen',
            signature,
        ].join('\n'),
    };
}

// ---------------------------------------------------------------------------------------------
// Demo ohne Netz. Echter Versand:  GMAIL_USER=... GMAIL_APP_PASSWORD=... und sendMail()/createDraft() aufrufen.
// ---------------------------------------------------------------------------------------------
async function demo() {
    assert.throws(() => requireGmailCredentials({}), /GMAIL_USER/);
    assert.deepEqual(requireGmailCredentials({ GMAIL_USER: 'me@example.com', GMAIL_APP_PASSWORD: 'app-password-placeholder' }),
        { user: 'me@example.com', pass: 'app-password-placeholder' });

    const email: ComposedEmail = {
        to: 'jobs@example.com',
        cc: 'copy@example.com',
        subject: 'Bewerbung als Entwickler für Größeres',
        text: 'Sehr geehrte Damen und Herren,\n\nanbei meine Unterlagen.',
        attachments: [{ filename: 'lebenslauf.pdf', content: Buffer.from('%PDF-1.4 demo') }],
    };
    const raw = (await buildRawMessage('me@example.com', email)).toString('utf8');
    assert.match(raw, /^From: me@example\.com/m);
    assert.match(raw, /^To: jobs@example\.com/m);
    assert.match(raw, /^Cc: copy@example\.com/m);
    assert.match(raw, /^Subject: =\?UTF-8\?/m);                       // Umlaute im Betreff sind kodiert
    assert.match(raw, /Content-Type: multipart\/mixed/);               // Anhang -> multipart
    assert.match(raw, /filename=lebenslauf\.pdf/);
    assert.match(raw, new RegExp(Buffer.from('%PDF-1.4 demo').toString('base64')));

    const followUp = composeFollowUp({ to: email.to, subject: email.subject, sentAt: '2026-03-05T10:00:00Z' }, 'Ada Example');
    assert.equal(followUp.subject, email.subject);
    assert.match(followUp.text, /am 5\. März 2026/);
    assert.doesNotMatch(composeFollowUp({ to: email.to, subject: email.subject }, 'Ada').text, / am \d/);
    console.log('ok: MIME-Nachricht mit Anhang gebaut, Zugangsdaten-Prüfung und Nachfass-Betreff stimmen (kein Netz)');
}

demo().catch((err) => { console.error(err); process.exit(1); });
