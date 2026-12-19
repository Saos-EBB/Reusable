/*
 * HTML-Mails aus Bausteinen, ohne API-Key als Datei-Vorschau
 *
 * Wozu:      Transaktionsmails (Bestellbestätigung, Versand, Passwort) sollen einheitlich aussehen, in
 *            jedem Mailprogramm funktionieren und sich lokal ansehen lassen, ohne dass je eine echte Mail
 *            rausgeht. Dafür reichen ein paar String-Funktionen; eine Template-Engine braucht es nicht.
 * Ablauf:    1. Bausteine `p`, `small`, `button`, `facts` liefern HTML-Schnipsel mit Inline-Styles.
 *            2. `layout()` setzt Rahmen, Preheader, Überschrift, Inhalt und Fußzeile zusammen.
 *            3. Alles Dynamische geht durch `esc()`. Links in `button()` nur mit https: (bzw. http: oder mailto:),
 *               sonst wirft er: esc() entschärft Zeichen, aber nicht `javascript:` oder `data:` als Ziel.
 *            4. `Mailer.send()`: ohne API-Key wird nichts verschickt; Betreff ins Log, HTML und Anhänge
 *               als Dateien in einen Vorschau-Ordner. Mit Key geht es an den Anbieter.
 *            5. Der Anbieter (Resend) wirft bei Fehlern nicht, sondern liefert `{ error }`: selbst werfen.
 * Herkunft:  eigenes Projekt (privat): backend/src/common/mail/mail-layout.ts, backend/src/common/mail/mail.service.ts
 * Braucht:   nichts zum Ausprobieren. Für echten Versand: npm i resend (im Projekt Resend; die Schnittstelle
 *            `MailProvider` unten passt auf `new Resend(key).emails`).
 * Starten:   node mail-layout-und-lokale-vorschau.ts
 *            (schreibt eine Beispielmail nach $TMPDIR/mail-preview-demo/ und gibt den Pfad aus;
 *            das fertige HTML zum Ansehen liegt auch als mail-layout-und-lokale-vorschau.html daneben)
 * Geprüft:   ja, am 2026-11-22 mit `node mail-layout-und-lokale-vorschau.ts` und `tsc --noEmit --strict`;
 *            der Versand über Resend selbst nicht (kein API-Key), nur gegen eine Attrappe mit gleicher Schnittstelle
 */
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// ---- Bausteine -------------------------------------------------------------------------------------
// Warum so altmodisch: Mailprogramme sind keine Browser. Outlook (Windows) rendert mit der Word-Engine,
// Gmail wirft <style>-Blöcke teils weg. Was überall geht: Tabellen fürs Raster und Inline-Styles.
// Kein Flexbox, kein Grid, keine externen Stylesheets, keine Webfonts.
export interface MailBrand { name: string; legalName: string; address: string; email: string }

const C = { bg: '#f2f2ee', card: '#ffffff', ink: '#222222', muted: '#666666', accent: '#1f5fa8', line: '#dddddd' };
const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";

/** Pflicht für alles, was von außen kommt (Namen, Produkttitel, Adressen): sonst kann ein Kunde mit
 *  dem Namen "<a href=...>" Links in die Mail an den Shop-Betreiber schmuggeln. */
export function esc(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

// p/small nehmen fertiges HTML (damit <strong> und Links möglich sind): der Aufrufer muss selbst esc() rufen.
export const p = (html: string) => `<p style="margin:0 0 14px;font:16px/1.6 ${SANS};color:${C.ink}">${html}</p>`;
export const small = (html: string) => `<p style="margin:0 0 10px;font:14px/1.6 ${SANS};color:${C.muted}">${html}</p>`;

/** Nur absolute Links mit erlaubtem Schema. Ein relativer Link ist in einer Mail ohnehin kaputt. */
export function safeHref(href: string): string {
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        throw new Error(`Kein absoluter Link: ${href}`);
    }
    if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) throw new Error(`Link-Schema nicht erlaubt: ${url.protocol}`);
    return url.href;
}

// Button als Tabellenzelle mit Hintergrundfarbe: ein <a> mit padding allein verliert in Outlook seine Fläche.
export const button = (href: string, label: string) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 8px"><tr><td style="border-radius:6px;background:${C.accent}">` +
    `<a href="${esc(safeHref(href))}" style="display:inline-block;padding:13px 26px;font:600 15px ${SANS};color:#ffffff;text-decoration:none;border-radius:6px">${esc(label)}</a></td></tr></table>`;

/** Zeilen wie "Bestellnummer   #ABCD1234". role="presentation": Screenreader sollen das Layout nicht als Datentabelle vorlesen. */
export const facts = (rows: [string, string][]) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:6px 0 18px;border-top:1px solid ${C.line}">` +
    rows.map(([k, v]) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${C.line};font:14px ${SANS};color:${C.muted}">${esc(k)}</td>` +
        `<td align="right" style="padding:10px 0;border-bottom:1px solid ${C.line};font:600 15px ${SANS};color:${C.ink}">${esc(v)}</td></tr>`).join('') +
    `</table>`;

export function layout(brand: MailBrand, opts: { preheader: string; title: string; body: string }): string {
    // color-scheme light: bewusst helles Design. Ohne die Angabe färben manche Programme im Dunkelmodus
    // Hintergründe um, die Textfarben aber nicht, und die Mail wird unlesbar.
    // Preheader: der Text, den der Posteingang neben dem Betreff als Vorschau zeigt. Ohne ihn steht dort
    // der Anfang der Mail ("Shopname Bestellung eingegangen ..."). Sichtbar ist der Span nicht.
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${esc(opts.title)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(opts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td style="padding:0 8px 18px;font:400 24px ${SERIF};color:${C.ink}">${esc(brand.name)}</td></tr>
    <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:12px;padding:32px 30px">
      <h1 style="margin:0 0 18px;font:600 26px/1.25 ${SERIF};color:${C.ink}">${esc(opts.title)}</h1>
      ${opts.body}
    </td></tr>
    <tr><td style="padding:20px 8px;font:12px/1.6 ${SANS};color:${C.muted}">
      ${esc(brand.legalName)} · ${esc(brand.address.replace(/\n/g, ', '))} · ${esc(brand.email)}<br>
      Fragen? Antworte einfach auf diese Mail.
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

// ---- Versand mit lokaler Vorschau ------------------------------------------------------------------
export interface Attachment { filename: string; content: Buffer }
export interface Mail { to: string; subject: string; html: string; attachments?: Attachment[] }

/** Form von `new Resend(key).emails`: liefert bei Fehlern `{ error }` statt zu werfen. */
export interface MailProvider {
    send(mail: Mail & { from: string; replyTo: string }): Promise<{ error: { message: string } | null }>;
}

export class Mailer {
    private readonly brand: MailBrand;
    private readonly provider: MailProvider | null;
    private readonly opts: { from: string; previewDir: string; production: boolean; log?: (line: string) => void };

    /** provider = null heißt: kein API-Key gesetzt. */
    constructor(brand: MailBrand, provider: MailProvider | null, opts: Mailer['opts']) {
        this.brand = brand;
        this.provider = provider;
        this.opts = opts;
    }

    async send(mail: Mail): Promise<void> {
        const log = this.opts.log ?? console.log;
        if (!this.provider) {
            const files = mail.attachments?.map((a) => a.filename).join(', ');
            log(`[mail, not sent] to ${mail.to}: ${mail.subject}${files ? ` (attachments: ${files})` : ''}`);
            // Die Vorschau ist Komfort: scheitert sie (Ordner nicht schreibbar), darf der Ablauf weiterlaufen.
            await this.preview(mail).catch((err: Error) => log(`mail preview not saved: ${err.message}`));
            return;
        }
        // replyTo auf die eigene Kontaktadresse: der Absender ist oft eine technische Adresse
        // (noreply@, Subdomain des Anbieters), Kunden sollen trotzdem einfach antworten können.
        const { error } = await this.provider.send({ from: this.opts.from, replyTo: this.brand.email, ...mail });
        // Ohne diese Zeile gilt eine abgelehnte Mail (falsche Domain, Limit erreicht) als gesendet.
        if (error) throw new Error(error.message);
    }

    private async preview(mail: Mail): Promise<void> {
        // Nie in Produktion schreiben: fehlt dort versehentlich der Key, lägen sonst Kundendaten als
        // Dateien auf der Platte. (Dann lieber nur die Logzeile oben, die den Fehler sichtbar macht.)
        if (this.opts.production) return;
        await mkdir(this.opts.previewDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const slug = mail.subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
        await writeFile(path.join(this.opts.previewDir, `${stamp}_${slug}.html`), `<!-- to: ${esc(mail.to)} -->\n${mail.html}`);
        for (const a of mail.attachments ?? []) {
            // basename: ein Dateiname aus Nutzerdaten darf nicht aus dem Ordner herausführen
            await writeFile(path.join(this.opts.previewDir, `${stamp}_${path.basename(a.filename)}`), a.content);
        }
    }
}

// ---- Eine konkrete Mail ----------------------------------------------------------------------------
export function orderConfirmation(brand: MailBrand, order: { number: string; customer: string; total: string; url: string }): string {
    return layout(brand, {
        preheader: `Bestellung ${order.number} ist eingegangen.`,
        title: 'Danke für deine Bestellung',
        body:
            p(`Hallo ${esc(order.customer)},`) +
            p('deine Bestellung ist bei uns eingegangen. Wir melden uns, sobald sie unterwegs ist.') +
            facts([['Bestellnummer', order.number], ['Summe', order.total]]) +
            button(order.url, 'Bestellung ansehen') +
            small('Die Rechnung findest du im Anhang.'),
    });
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
async function demo() {
    const brand: MailBrand = { name: 'Beispielshop', legalName: 'Beispiel GmbH', address: 'Musterweg 1\n12345 Musterstadt', email: 'hallo@example.com' };
    const html = orderConfirmation(brand, { number: '#AB12', customer: '<b>Ada</b> & Co', total: '42,00 €', url: 'https://example.com/orders/1?a=1&b=2' });
    assert.match(html, /Hallo &lt;b&gt;Ada&lt;\/b&gt; &amp; Co/);            // Kundeneingabe ist entschärft
    assert.match(html, /href="https:\/\/example\.com\/orders\/1\?a=1&amp;b=2"/);
    assert.throws(() => button('javascript:alert(1)', 'x'), /Schema/);
    assert.throws(() => button(' JaVaScRiPt:alert(1)', 'x'), /Schema/);
    assert.throws(() => button('/orders/1', 'x'), /absoluter/);
    assert.match(html, /Musterweg 1, 12345 Musterstadt/);
    assert.doesNotMatch(html, /<style|<link|display:flex/);                    // nur Inline-Styles und Tabellen

    const previewDir = path.join(tmpdir(), 'mail-preview-demo');
    await rm(previewDir, { recursive: true, force: true });
    const lines: string[] = [];
    const mail: Mail = { to: 'ada@example.com', subject: 'Deine Bestellung #AB12', html, attachments: [{ filename: 'rechnung.pdf', content: Buffer.from('%PDF') }] };

    // 1. Ohne Anbieter: nichts geht raus, Vorschau liegt im Ordner
    await new Mailer(brand, null, { from: 'shop@example.com', previewDir, production: false, log: (l) => lines.push(l) }).send(mail);
    assert.equal(lines[0], '[mail, not sent] to ada@example.com: Deine Bestellung #AB12 (attachments: rechnung.pdf)');
    const files = (await readdir(previewDir)).sort();
    assert.equal(files.length, 2);
    assert.match(files[0], /_deine-bestellung-ab12\.html$/);
    assert.match(await readFile(path.join(previewDir, files[0]), 'utf8'), /^<!-- to: ada@example\.com -->\n<!doctype html>/);

    // 2. In Produktion wird nie eine Vorschau geschrieben
    await rm(previewDir, { recursive: true, force: true });
    await new Mailer(brand, null, { from: 'shop@example.com', previewDir, production: true, log: () => { } }).send(mail);
    await assert.rejects(readdir(previewDir));

    // 3. Mit Anbieter: replyTo gesetzt; `{ error }` wird zur Exception
    const sent: unknown[] = [];
    const ok: MailProvider = { send: async (m) => { sent.push(m); return { error: null }; } };
    await new Mailer(brand, ok, { from: 'shop@example.com', previewDir, production: true }).send(mail);
    assert.deepEqual((sent[0] as { replyTo: string; from: string }).replyTo, 'hallo@example.com');
    const failing: MailProvider = { send: async () => ({ error: { message: 'domain not verified' } }) };
    await assert.rejects(new Mailer(brand, failing, { from: 'shop@example.com', previewDir, production: true }).send(mail), /domain not verified/);

    // Zum Ansehen noch einmal schreiben
    await new Mailer(brand, null, { from: 'shop@example.com', previewDir, production: false, log: () => { } }).send(mail);
    console.log(`ok: Vorschau in ${previewDir}`);
}

demo().catch((err) => { console.error(err); process.exit(1); });
