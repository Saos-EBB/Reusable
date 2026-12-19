/*
 * IMAP nur lesend: Gesendet-Ordner finden, Envelopes holen, Textteil gezielt nachladen
 *
 * Wozu:      Ein Programm gleicht den eigenen Datenbestand mit dem Postfach ab (was wurde gesendet, worauf
 *            kam eine Antwort?), darf dabei aber garantiert nichts verändern: nichts senden, löschen,
 *            verschieben oder als gelesen markieren. Und es soll nicht das ganze Postfach herunterladen.
 * Ablauf:    1. Ordner mit `readOnly: true` öffnen (IMAP EXAMINE statt SELECT).
 *            2. Gesendet-Ordner über das SPECIAL-USE-Flag `\Sent` finden; der Name ist je Sprache anders.
 *            3. Erst nur Envelopes (Absender, Empfänger, Betreff, Datum), Gmail-Labels und UIDs holen.
 *            4. Lokal entscheiden, welche Mails interessieren.
 *            5. Nur für diese: BODYSTRUCTURE holen, den passenden Textteil suchen
 *               (text/plain vor text/html, Anhänge überspringen), genau diesen Teil mit Größenlimit laden.
 * Herkunft:  eigenes Projekt (privat): mail/gmail.ts (sentMailboxPath, fetchSentMails, fetchInboxReplies, textTeil,
 *            fetchReplyTexts, istBewerbung), lib/gmail-sync.ts (die Zusagen des Syncs), test/gmail-sync.test.ts
 * Braucht:   imapflow 2 (npm i imapflow). Env: IMAP_HOST (Standard imap.gmail.com), IMAP_USER, IMAP_PASSWORD
 *            (bei Gmail ein App-Passwort).
 * Starten:   node imap-postfach-nur-lesend.ts
 *            (Demo ohne Netz: prüft die reinen Funktionen. Mit gesetztem IMAP_USER/IMAP_PASSWORD liest sie
 *            zusätzlich die Mails der letzten 7 Tage aus dem Gesendet-Ordner und gibt die Anzahl aus.)
 * Geprüft:   nein, nur die reinen Funktionen (am 2026-11-15, `node imap-postfach-nur-lesend.ts`) und
 *            `tsc --noEmit --strict`; die IMAP-Aufrufe nicht gegen einen Server geprüft (kein Konto in der Prüfumgebung)
 *
 * Zusagen, die ein solcher Abgleich im Code festhalten sollte (so im Projekt):
 *   1. read-only gegenüber dem Postfach;
 *   2. füllt nur Lücken: ein vorhandenes Datum im eigenen Bestand wird nie von einem heuristischen Treffer überschrieben;
 *   3. ändert keinen Status, mit ausdrücklich benannten Ausnahmen.
 */
import assert from 'node:assert/strict';
import { ImapFlow } from 'imapflow';
import type { MessageStructureObject } from 'imapflow';

export interface SentMail { to: string[]; subject: string; date: Date; labels: string[] }
export interface InboxMail { uid: number; from: string; subject: string; date: Date }

async function withImapClient<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const { IMAP_HOST = 'imap.gmail.com', IMAP_USER, IMAP_PASSWORD } = process.env;
    if (!IMAP_USER || !IMAP_PASSWORD) throw new Error('IMAP_USER / IMAP_PASSWORD missing in environment');
    const client = new ImapFlow({ host: IMAP_HOST, port: 993, secure: true, auth: { user: IMAP_USER, pass: IMAP_PASSWORD }, logger: false });
    await client.connect();
    try {
        return await fn(client);
    } finally {
        await client.logout();
    }
}

/** Gmail nennt den Ordner je nach Kontosprache "[Gmail]/Sent Mail", "[Gmail]/Gesendet", ...
 *  Das Flag \Sent (RFC 6154) ist sprachunabhängig. Der feste Name ist nur Notnagel für Server ohne SPECIAL-USE. */
async function sentMailboxPath(client: ImapFlow): Promise<string> {
    const boxes = await client.list();
    return boxes.find((b) => b.specialUse === '\\Sent')?.path ?? '[Gmail]/Sent Mail';
}

export async function fetchSentMails(since: Date): Promise<SentMail[]> {
    return withImapClient(async (client) => {
        // readOnly ist hier keine Optimierung, sondern die Zusage: in diesem Modus KANN der Server keine
        // Flags setzen. Ohne es markiert schon das Laden eines Body-Teils die Mail als gelesen.
        await client.mailboxOpen(await sentMailboxPath(client), { readOnly: true });
        const mails: SentMail[] = [];
        // `labels: true` ist die Gmail-Erweiterung X-GM-EXT-1. Server ohne sie lassen msg.labels weg.
        // Dann bleibt die Liste leer und ein Label-Filter verwirft alles. Das ist die richtige Richtung:
        // lieber nichts erkennen als stillschweigend das ganze Postfach als Treffer behandeln.
        for await (const msg of client.fetch({ since }, { envelope: true, labels: true })) {
            const to = (msg.envelope?.to ?? []).map((a) => a.address).filter((a): a is string => !!a);
            if (to.length === 0) continue;
            mails.push({
                to,
                subject: msg.envelope?.subject ?? '',
                date: new Date(msg.envelope?.date ?? Date.now()),
                labels: [...(msg.labels ?? [])],
            });
        }
        return mails;
    });
}

export async function fetchInbox(since: Date): Promise<InboxMail[]> {
    return withImapClient(async (client) => {
        await client.mailboxOpen('INBOX', { readOnly: true });
        const mails: InboxMail[] = [];
        // UID mitnehmen: nur damit lässt sich später gezielt der Text einzelner Mails nachladen.
        // (Sequenznummern verschieben sich, sobald Mails gelöscht werden; UIDs bleiben.)
        for await (const msg of client.fetch({ since }, { envelope: true, uid: true })) {
            const from = msg.envelope?.from?.[0]?.address;
            if (!from) continue;
            mails.push({ uid: msg.uid, from, subject: msg.envelope?.subject ?? '', date: new Date(msg.envelope?.date ?? Date.now()) });
        }
        return mails;
    });
}

// ---- Reine Funktionen (ohne Server testbar) --------------------------------------------------------

/** Nummer des ersten Teils mit dem gesuchten MIME-Typ, Anhänge übersprungen. Tiefensuche durch die
 *  Struktur (multipart/mixed > multipart/alternative > text/plain ...). */
export function findTextPart(node: MessageStructureObject | undefined, type: string): string | null {
    if (!node) return null;
    if (node.childNodes?.length) {
        for (const child of node.childNodes) {
            const hit = findTextPart(child, type);
            if (hit) return hit;
        }
        return null;
    }
    // Eine einteilige Mail hat keine Teilnummer in der Struktur; ihr Body ist Teil "1".
    // Eine angehängte .txt-Datei ist auch text/plain, darum die Prüfung auf disposition.
    return node.type === type && node.disposition !== 'attachment' ? node.part ?? '1' : null;
}

const WANTED_LABELS = ['Bewerbung', 'Beworben'];
const REPLY_PREFIX = /^\s*(re|aw|wg|fw|fwd)\s*:/i;

/** Welche gesendeten Mails zählen? Label ODER Stichwort im Betreff.
 *  Fallstrick aus dem Projekt: Gmail liefert Unterlabels als Pfad ("Bewerbungen/Beworben"). Ein exakter
 *  Vergleich mit "Beworben" passte nie, der Abgleich erkannte monatelang keine einzige Mail.
 *  Darum nur den letzten Pfadteil vergleichen. */
export function isRelevant(mail: Pick<SentMail, 'subject' | 'labels'>): boolean {
    const byLabel = mail.labels.some((label) => {
        const name = label.toLowerCase().split('/').pop()!;
        return WANTED_LABELS.some((w) => name === w.toLowerCase());
    });
    // Antworten und Weiterleitungen gehören zu einem bestehenden Vorgang und würden sonst doppelt zählen.
    return byLabel || (/bewerbung/i.test(mail.subject) && !REPLY_PREFIX.test(mail.subject));
}

// ---- Text gezielt nachladen ------------------------------------------------------------------------
export async function fetchTexts(uids: number[]): Promise<Map<number, { text: string; html: boolean }>> {
    const texts = new Map<number, { text: string; html: boolean }>();
    if (uids.length === 0) return texts; // gar nicht erst verbinden
    return withImapClient(async (client) => {
        await client.mailboxOpen('INBOX', { readOnly: true });
        // Erst alle Strukturen einsammeln, dann laden: Während ein fetch() läuft, darf auf derselben
        // Verbindung kein weiteres Kommando abgesetzt werden (imapflow blockiert sonst).
        const structures: { uid: number; structure?: MessageStructureObject }[] = [];
        for await (const msg of client.fetch(uids.join(','), { bodyStructure: true, uid: true }, { uid: true })) {
            structures.push({ uid: msg.uid, structure: msg.bodyStructure });
        }
        for (const { uid, structure } of structures) {
            const plain = findTextPart(structure, 'text/plain');
            const part = plain ?? findTextPart(structure, 'text/html');
            if (!part) continue;
            try {
                // maxBytes: ein Newsletter mit 5 MB HTML soll den Lauf nicht aufblähen.
                // imapflow dekodiert Textteile (Base64/quoted-printable) und wandelt sie nach UTF-8.
                const { content } = await client.download(String(uid), part, { uid: true, maxBytes: 200_000 });
                if (!content) continue;
                const chunks: Buffer[] = [];
                for await (const chunk of content) chunks.push(chunk as Buffer);
                texts.set(uid, { text: Buffer.concat(chunks).toString('utf8'), html: !plain });
            } catch {
                // Eine einzelne kaputte Mail fehlt dann einfach in der Map und kippt nicht den ganzen Abgleich.
            }
        }
        return texts;
    });
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
async function demo() {
    const leaf = (type: string, part?: string, disposition?: string) => ({ type, part, disposition }) as MessageStructureObject;
    const multi = (type: string, ...childNodes: MessageStructureObject[]) => ({ type, childNodes }) as MessageStructureObject;

    // einteilige Mail: keine Teilnummer -> "1"
    assert.equal(findTextPart(leaf('text/plain'), 'text/plain'), '1');
    // übliche Mail mit Anhang: mixed > alternative > (plain, html), dazu eine angehängte Textdatei
    const mail = multi('multipart/mixed',
        leaf('text/plain', '1', 'attachment'),
        multi('multipart/alternative', leaf('text/plain', '2.1'), leaf('text/html', '2.2')),
        leaf('application/pdf', '3', 'attachment'));
    assert.equal(findTextPart(mail, 'text/plain'), '2.1');   // der Anhang "1" wird übersprungen
    assert.equal(findTextPart(mail, 'text/html'), '2.2');
    // nur HTML vorhanden: plain fehlt, der Aufrufer fällt auf html zurück
    assert.equal(findTextPart(multi('multipart/alternative', leaf('text/html', '1')), 'text/plain'), null);
    assert.equal(findTextPart(undefined, 'text/plain'), null);

    assert.equal(isRelevant({ subject: 'Hallo', labels: ['Bewerbungen/Beworben'] }), true);   // Unterlabel
    assert.equal(isRelevant({ subject: 'Bewerbung als Entwickler', labels: [] }), true);
    assert.equal(isRelevant({ subject: 'AW: Bewerbung als Entwickler', labels: [] }), false); // Antwort zählt nicht neu
    assert.equal(isRelevant({ subject: 'Rechnung', labels: ['Beworbenes'] }), false);
    assert.equal(isRelevant({ subject: 'Rechnung', labels: [] }), false);                     // ohne Labels: nichts, nicht alles

    assert.equal((await fetchTexts([])).size, 0); // ohne UIDs keine Verbindung
    console.log('ok: Textteil-Suche und Label-Filter (kein Netz)');

    if (process.env.IMAP_USER && process.env.IMAP_PASSWORD) {
        const sent = await fetchSentMails(new Date(Date.now() - 7 * 86_400_000));
        console.log(`Gesendet in 7 Tagen: ${sent.length}, davon relevant: ${sent.filter(isRelevant).length}`);
    }
}

demo().catch((err) => { console.error(err); process.exit(1); });
