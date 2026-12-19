/*
 * PDF erzeugen, Variante 2: mit pdfkit in einen Buffer rendern
 *
 * Wozu:      Belege mit festem Raster (Rechnung, Lieferschein, Etikett) direkt im Server-Prozess erzeugen:
 *            ohne Browser, in Millisekunden, als Buffer für Datenbank (bytea), Mailanhang oder HTTP-Antwort.
 *            Man zeichnet mit Koordinaten; dafür muss man Umbruch und Spalten selbst rechnen.
 * Ablauf:    1. Eingabe ist ein reines Datenobjekt (`InvoiceData`), keine DB, kein Request: so testbar.
 *            2. `new PDFDocument(...)`: das Dokument ist ein Stream. `data`-Stücke sammeln, bei `end` zu
 *               einem Buffer verbinden, das Ganze in ein Promise packen.
 *            3. Kopf, Tabelle, Summe zeichnen; `y` selbst mitführen und vor jeder Zeile prüfen, ob sie
 *               noch auf die Seite passt.
 *            4. Fußzeile mit Seitenzahl zum Schluss auf alle Seiten setzen (braucht `bufferPages: true`).
 *            5. `doc.end()`.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice-pdf.ts, shop-packing-slip-pdf.ts,
 *            shop-pdf-style.ts, shop-packing-slip.service.ts
 * Braucht:   pdfkit 0.20 (npm i pdfkit; für tsc zusätzlich @types/pdfkit)
 * Starten:   node pdf-erzeugen.pdfkit.ts          (mit einem Pfad als Argument speichert es das PDF)
 * Geprüft:   ja, am 2026-11-15 mit `node pdf-erzeugen.pdfkit.ts` (1 Seite; 60 Positionen ergeben 2 Seiten
 *            mit Fußzeile auf jeder) und `tsc --noEmit --strict`
 *
 * Für echte Rechnungen: Die Pflichtangaben (in Deutschland § 14 Abs. 4 UStG: Name und Anschrift beider
 * Seiten, Steuernummer oder USt-IdNr., fortlaufende Nummer, Rechnungs- und Leistungsdatum, Menge und Art,
 * Entgelt nach Steuersätzen; Kleinunternehmer stattdessen den Hinweis auf § 19 UStG) im Code als Kommentar
 * an die Stelle schreiben, die sie druckt. Dieses Beispiel ist bewusst unvollständig.
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import PDFDocument from 'pdfkit';

export interface InvoiceData {
    number: string;
    issuedAt: Date;
    seller: { name: string; address: string; email: string };
    buyer: { name: string; address: string };
    lines: { quantity: number; title: string; unitCents: number }[];
}

// Gemeinsame Stilwerte an einer Stelle: Rechnung, Lieferschein usw. sehen gleich aus.
// Nur die 14 PDF-Standardschriften (Helvetica, Times, Courier): sie müssen nicht eingebettet werden
// und können Umlaute, ß und €. Für andere Zeichen (z. B. kyrillisch) eine TTF mit doc.registerFont laden.
const STYLE = { ink: '#222222', muted: '#666666', line: '#cccccc', font: 'Helvetica', bold: 'Helvetica-Bold' } as const;
const M = 50; // Rand in PDF-Punkten (1 pt = 1/72 Zoll; A4 = 595 x 842 pt)

// Geld immer als ganze Cent rechnen und erst hier formatieren.
const euro = (cents: number) => (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
// Feste Zeitzone: der Server läuft meist in UTC, eine Rechnung von 00:30 Uhr trüge sonst das Datum von gestern.
export const formatDate = (d: Date) => d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' });

export function renderInvoicePdf(d: InvoiceData): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({
            size: 'A4',
            margin: M,
            // Hält alle Seiten im Speicher, bis end() kommt. Nur so kann man am Schluss auf frühere Seiten
            // zurückgehen (switchToPage) und "Seite 1 von 3" schreiben; ohne die Option sind sie schon weg.
            bufferPages: true,
            info: { Title: `Rechnung ${d.number}`, Author: d.seller.name },
        });
        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        const W = doc.page.width - M * 2;

        // Kopf: Verkäufer links groß, Anschrift rechts
        doc.font(STYLE.bold).fontSize(20).fillColor(STYLE.ink).text(d.seller.name, M, M, { lineBreak: false });
        doc.font(STYLE.font).fontSize(9).fillColor(STYLE.muted)
            .text([...d.seller.address.split('\n'), d.seller.email].join('\n'), M, M, { width: W, align: 'right' });
        doc.moveTo(M, M + 50).lineTo(M + W, M + 50).lineWidth(1).strokeColor(STYLE.line).stroke();

        // Empfänger und Eckdaten
        doc.fontSize(10).fillColor(STYLE.ink).text(`${d.buyer.name}\n${d.buyer.address}`, M, 140, { width: W / 2 });
        doc.font(STYLE.bold).fontSize(18).text('Rechnung', M, 230);
        doc.font(STYLE.font).fontSize(9).fillColor(STYLE.muted).text(`Nr. ${d.number}   ·   Datum ${formatDate(d.issuedAt)}`, M, 254);

        // Tabelle. pdfkit kennt keine Tabellen: Spalten sind x-Positionen, die Zeilenhöhe rechnet man selbst.
        let y = 290;
        const cols = { qty: M, title: M + 40, unit: M + W - 160, total: M + W - 80 };
        const titleWidth = cols.unit - cols.title - 10;
        const header = () => {
            doc.font(STYLE.bold).fontSize(8).fillColor(STYLE.muted);
            doc.text('Menge', cols.qty, y, { width: 36 });
            doc.text('Artikel', cols.title, y, { width: titleWidth });
            doc.text('Einzelpreis', cols.unit, y, { width: 80, align: 'right' });
            doc.text('Gesamt', cols.total, y, { width: 80, align: 'right' });
            y += 14;
            doc.moveTo(M, y - 3).lineTo(M + W, y - 3).lineWidth(0.5).strokeColor(STYLE.line).stroke();
        };
        header();

        let totalCents = 0;
        for (const line of d.lines) {
            const lineTotal = line.quantity * line.unitCents;
            totalCents += lineTotal;
            doc.font(STYLE.font).fontSize(9);
            // Höhe VOR dem Zeichnen messen (langer Titel bricht um), dann entscheiden, ob die Zeile noch passt.
            // Passt sie nicht: neue Seite und Tabellenkopf wiederholen. Verlässt man sich auf den automatischen
            // Umbruch von pdfkit, landet nur die eine Zelle auf der neuen Seite und die Zeile ist zerrissen.
            const height = Math.max(doc.heightOfString(line.title, { width: titleWidth }), 12) + 6;
            if (y + height > doc.page.height - 100) { doc.addPage(); y = M; header(); doc.font(STYLE.font).fontSize(9); }
            doc.fillColor(STYLE.ink).text(`${line.quantity}×`, cols.qty, y, { width: 36 });
            doc.text(line.title, cols.title, y, { width: titleWidth });
            doc.text(euro(line.unitCents), cols.unit, y, { width: 80, align: 'right' });
            doc.text(euro(lineTotal), cols.total, y, { width: 80, align: 'right' });
            y += height;
        }

        // Summe
        y += 8;
        doc.font(STYLE.bold).fontSize(11).fillColor(STYLE.ink);
        doc.text('Gesamtbetrag', cols.unit - 60, y, { width: 140 });
        doc.text(euro(totalCents), cols.total, y, { width: 80, align: 'right' });

        // Fußzeile auf JEDER Seite, erst jetzt, weil erst jetzt die Seitenzahl feststeht.
        const range = doc.bufferedPageRange();
        for (let i = range.start; i < range.start + range.count; i++) {
            doc.switchToPage(i);
            // Die Fußzeile steht im unteren Rand. Ohne diese Zeile hält pdfkit den Text für "über den Rand
            // hinaus" und hängt für jede Fußzeile eine leere Seite an.
            doc.page.margins.bottom = 0;
            doc.font(STYLE.font).fontSize(7).fillColor(STYLE.muted).text(
                `${d.seller.name} · ${d.seller.address.replace(/\n/g, ', ')} · Seite ${i - range.start + 1} von ${range.count}`,
                M, doc.page.height - M - 10, { width: W, align: 'center', lineBreak: false },
            );
        }
        doc.end(); // ohne end() kommt nie 'end' und das Promise hängt für immer
    });
}

// Ausliefern (NestJS):  return new StreamableFile(buffer, { type: 'application/pdf', disposition: 'inline; filename="rechnung.pdf"' });
// Speichern:            INSERT ... (pdf bytea) mit dem Buffer als Parameter. Eine Rechnung wird EINMAL erzeugt und
//                       gespeichert, nicht bei jedem Abruf neu gerendert (sie darf sich nachträglich nicht ändern).

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length;

async function demo() {
    const base: InvoiceData = {
        number: 'RE-2026-0001',
        issuedAt: new Date('2026-03-04T23:30:00Z'), // in Berlin schon der 5. März
        seller: { name: 'Beispielshop', address: 'Musterweg 1\n12345 Musterstadt', email: 'hallo@example.com' },
        buyer: { name: 'Ada Example', address: 'Beispielallee 2\n54321 Beispielstadt' },
        lines: [
            { quantity: 2, title: 'Mütze „Größe M“', unitCents: 1990 },
            { quantity: 1, title: 'Schal mit einem sehr langen Titel, der in der Artikelspalte umbrechen muss, weil er nicht in eine Zeile passt', unitCents: 3450 },
        ],
    };
    assert.equal(formatDate(base.issuedAt), '05.03.2026');
    assert.equal(euro(7430).replace(/\s/g, ' '), '74,30 €');

    const pdf = await renderInvoicePdf(base);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pdf.subarray(-6).toString().trim(), '%%EOF');   // vollständig, nicht mitten im Stream abgeschnitten
    assert.equal(pageCount(pdf), 1);
    assert.ok(pdf.toString('latin1').includes('(Rechnung RE-2026-0001)'), 'Titel steht in den Metadaten');

    // Viele Positionen: Umbruch mit wiederholtem Tabellenkopf, und die Fußzeilen erzeugen keine Leerseiten
    const many = await renderInvoicePdf({ ...base, lines: Array.from({ length: 60 }, (_, i) => ({ quantity: 1, title: `Artikel ${i + 1}`, unitCents: 100 })) });
    assert.equal(pageCount(many), 2);

    if (process.argv[2]) await writeFile(process.argv[2], pdf);
    console.log(`ok: ${pdf.length} Bytes, 1 Seite; 60 Positionen -> ${pageCount(many)} Seiten`);
}

demo().catch((err) => { console.error(err); process.exit(1); });
