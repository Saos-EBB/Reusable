/*
 * PDF erzeugen, Variante 1: HTML-String bauen, Headless-Chromium druckt A4 (Playwright)
 *
 * Wozu:      Dokumente mit Fließtext (Brief, Lebenslauf, Bericht) als PDF. Das Layout schreibt man in HTML
 *            und Print-CSS, was jeder kann und im Browser ansehen kann; Chromium macht daraus das PDF.
 *            Umbruch, Silbentrennung, Blocksatz und Schriften kommen vom Browser.
 * Ablauf:    1. Eine reine Funktion baut aus Daten ein vollständiges HTML-Dokument (mit <style>, ohne
 *               externe Dateien). Escaping selbst erledigen.
 *            2. `renderPdf(html)`: Chromium starten, `page.setContent`, `page.pdf`, Browser im finally schließen.
 *            3. Seitengröße und Ränder stehen im CSS (`@page`), nicht in den pdf()-Optionen.
 * Herkunft:  eigenes Projekt (privat): lib/anschreiben-pdf.ts (anschreibenHtml, renderPdf), lib/versand-anhaenge.ts,
 *            test/anschreiben-pdf.test.ts
 * Braucht:   playwright 1.63 mit installiertem Chromium (npm i playwright && npx playwright install chromium).
 *            Rund 300 MB Browser und etwa 1 s Startzeit pro PDF: für einen Server mit vielen kleinen PDFs
 *            ist pdf-erzeugen.pdfkit.ts die leichtere Wahl.
 * Starten:   node pdf-erzeugen.playwright.ts          (schreibt nichts; mit einem Pfad als Argument speichert es das PDF)
 * Geprüft:   ja, am 2026-11-15 mit `node pdf-erzeugen.playwright.ts` (Chromium aus Playwright, 1 Seite A4,
 *            langer Text 3 Seiten) und `tsc --noEmit --strict`
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

export interface Letter {
    sender: { name: string; lines: string[] };
    recipient: string[];
    date: Date;
    subject: string;
    /** Absätze durch Leerzeile getrennt, wie der Text aus einer Textdatei kommt. */
    body: string;
}

// Kein Template-System, also selbst escapen. Jede Stelle, an der Daten ins HTML kommen, geht hier durch.
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Rein: Daten rein, HTML raus. Der Test prüft nur diesen String und startet keinen Browser.
 * Das Datum wird hereingereicht statt `new Date()` hier drin, sonst ist die Ausgabe nicht reproduzierbar.
 */
export function letterHtml(l: Letter): string {
    // Feste Zeitzone: ohne sie kippt das Datum auf einem UTC-Server kurz nach Mitternacht auf den Vortag.
    const date = l.date.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Berlin' });
    const paragraphs = l.body.trim().split(/\n\s*\n/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${esc(l.subject)}</title><style>
/* margin 0 an der Seite, Ränder als padding am Inhalt: mit @page-Rändern setzt Chromium eigene Kopf-/Fußbereiche
   und die Maße weichen je nach Version ab. Mit preferCSSPageSize gilt diese Regel statt der format-Option. */
@page { size: A4; margin: 0; }
/* Eine Schrift wählen, die auf dem Rechner wirklich installiert ist (fc-list). Fehlt sie, nimmt Chromium
   still eine Ersatzschrift mit anderen Breiten und der Umbruch stimmt nicht mehr. Maße in mm/pt, nicht px. */
body { margin: 0; font-family: 'Liberation Serif', 'Times New Roman', serif; font-size: 11.5pt; line-height: 1.45; color: #111; }
/* Briefaufbau nach DIN 5008: links 25 mm (Heftrand), rechts 20 mm */
.page { padding: 20mm 20mm 20mm 25mm; }
.sender { font-size: 9.5pt; color: #333; border-bottom: 0.4pt solid #999; padding-bottom: 3mm; }
.sender b { font-size: 13pt; color: #111; }
.recipient { margin-top: 18mm; min-height: 27mm; }   /* feste Höhe: das Adressfeld sitzt im Fensterumschlag */
.date { text-align: right; margin-top: 6mm; }
.subject { font-weight: bold; margin-top: 10mm; }
.text { margin-top: 8mm; }
/* hyphens: auto braucht lang="de" am <html>, sonst trennt Chromium nicht. */
p { margin: 0 0 3.5mm; text-align: justify; hyphens: auto; }
.closing { margin-top: 8mm; break-inside: avoid; }     /* Gruß nie allein auf die nächste Seite */
</style></head><body><div class="page">
<div class="sender"><b>${esc(l.sender.name)}</b><br>${l.sender.lines.map(esc).join(' · ')}</div>
<div class="recipient">${l.recipient.map(esc).join('<br>')}</div>
<div class="date">${esc(date)}</div>
<div class="subject">${esc(l.subject)}</div>
<div class="text">
${paragraphs}
</div>
<div class="closing">Mit freundlichen Grüßen<br><br>${esc(l.sender.name)}</div>
</div></body></html>`;
}

export async function renderPdf(html: string): Promise<Buffer> {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        // setContent statt goto: kein Webserver, keine Temp-Datei. 'load' wartet auch auf eingebettete Bilder.
        await page.setContent(html, { waitUntil: 'load' });
        return await page.pdf({
            format: 'A4',              // Rückfall, falls das CSS keine Größe nennt
            preferCSSPageSize: true,   // @page aus dem CSS gewinnt
            printBackground: true,     // sonst lässt Chromium Hintergrundfarben weg (wie der Druckdialog)
        });
    } finally {
        // Ohne finally bleibt bei einem Fehler ein Chromium-Prozess zurück; nach ein paar Dutzend ist der RAM voll.
        await browser.close();
    }
    // Viele PDFs hintereinander: EINEN Browser starten und pro Dokument nur eine neue Seite öffnen.
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;

async function demo() {
    const letter: Letter = {
        sender: { name: 'Ada Example', lines: ['Softwareentwicklerin', 'ada@example.com'] },
        recipient: ['Beispiel & Söhne GmbH', 'Musterstraße 1', '12345 Musterstadt'],
        date: new Date('2026-03-04T23:30:00Z'), // in Berlin schon der 5. März
        subject: 'Bewerbung als Entwicklerin <Backend>',
        body: 'Sehr geehrte Damen und Herren,\n\nerster Absatz.\nZweite Zeile.\n\nZweiter Absatz.',
    };

    // 1. Das HTML allein (so sieht der Unit-Test aus, ohne Browser)
    const html = letterHtml(letter);
    assert.match(html, /Beispiel &amp; Söhne GmbH<br>Musterstraße 1/);
    assert.match(html, /Entwicklerin &lt;Backend&gt;/);
    assert.match(html, /<p>erster Absatz\.<br>Zweite Zeile\.<\/p>\n<p>Zweiter Absatz\.<\/p>/);
    assert.match(html, /5\. März 2026/);

    // 2. Rendern
    const pdf = await renderPdf(html);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pageCount(pdf), 1);
    // A4 in PDF-Punkten: 595 x 842 (Chromium schreibt 594.96 x 841.92)
    assert.ok(/\/MediaBox\s*\[\s*0 0 59[45](\.\d+)? 84[12](\.\d+)?\s*\]/.test(pdf.toString('latin1')), 'Seite ist A4');

    // 3. Langer Text bricht von selbst auf eine zweite Seite um
    const long = await renderPdf(letterHtml({ ...letter, body: Array.from({ length: 30 }, (_, i) => `Absatz ${i + 1}. `.repeat(12)).join('\n\n') }));
    const longPages = pageCount(long);
    assert.ok(longPages > 1);

    if (process.argv[2]) await writeFile(process.argv[2], pdf);
    console.log(`ok: ${pdf.length} Bytes, 1 Seite A4; langer Text ${longPages} Seiten`);
}

demo().catch((err) => { console.error(err); process.exit(1); });
