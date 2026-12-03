/*
 * Downloads mit Dateinamen vom Nutzer: Content-Disposition über die Bibliothek, Uploads immer als attachment
 * Wozu:      Ein Download-Header per Template-String (`attachment; filename="${name}"`) geht kaputt, sobald der Name
 *            vom Nutzer kommt: "Łódź.pdf" oder ein Emoji lässt Node mit ERR_INVALID_CHAR werfen (500 statt Datei),
 *            ein " im Namen bricht das Quoting. Hochgeladene Dateien inline auszuliefern ist schlimmer: ein
 *            HTML- oder SVG-Upload läuft dann als Script auf der eigenen Domain (Stored XSS).
 * Ablauf:    1. Header nie selbst bauen: create() aus content-disposition (jshttp, MIT) setzt filename= mit
 *               ASCII-Ersatz und filename*=UTF-8''… nach RFC 6266/8187. In Express 5 macht res.attachment(name)
 *               dasselbe (nutzt dieselbe Bibliothek).
 *            2. Vorher path.basename(): content-disposition 3 entfernt Pfadteile nicht mehr selbst.
 *            3. Fremde Uploads immer `attachment`, nie `inline`. Dazu nosniff (Browser rät keinen Typ) und
 *               `Content-Security-Policy: sandbox` (falls die Datei doch angezeigt wird: kein Script, eigene Origin).
 *            4. Content-Type aus der eigenen DB/Tabelle, nicht aus dem Upload-Request.
 * Herkunft:  Eigenes Muster; Bibliothek content-disposition (jshttp, MIT). Anlass: myWebLib baut den PDF-Header
 *            per Template-String, dort aber nur mit selbst erzeugten Rechnungsnummern, also unkritisch.
 * Braucht:   Node 22, npm-Pakete express 5 und content-disposition 3 (ESM, Typen dabei; + @types/express für tsc).
 *            NestJS: `new StreamableFile(stream, { disposition: create(name) })`.
 * Starten:   npm i express content-disposition && node download-dateiname-sicher.ts
 * Geprüft:   ja, am 2026-12-03 mit `node download-dateiname-sicher.ts` (Node 22.23, express 5.3.0,
 *            content-disposition 3.1.0) und tsc --noEmit --strict.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { create } from 'content-disposition';
import express from 'express';

// Header für eine fremde Datei (Upload eines Nutzers). Immer Download, nie im Browser ausführen.
export function uploadDownloadHeaders(originalName: string, contentType: string): Record<string, string> {
    return {
        'Content-Type': contentType,
        'Content-Disposition': create(path.basename(originalName)),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'private, no-store',
    };
}

// ---- Demo: falsch gegen richtig -------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const app = express();
    app.get('/falsch', (req, res) => {
        res.set('Content-Disposition', `attachment; filename="${String(req.query.n)}"`);
        res.send('inhalt');
    });
    app.get('/richtig', (req, res) => {
        res.set(uploadDownloadHeaders(String(req.query.n), 'text/html; charset=utf-8'));
        res.send('<script>alert(1)</script>');
    });
    app.use((err: { code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(500).send(err.code ?? 'fehler');
    });

    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const get = (route: string, name: string) => fetch(`${base}/${route}?n=${encodeURIComponent(name)}`);

    // Template-String: Umlaute außerhalb Latin-1 und Zeilenumbrüche werfen in Node -> 500, " bricht das Quoting.
    assert.equal((await get('falsch', 'Łódź Bericht.pdf')).status, 500);
    assert.equal((await get('falsch', 'x\r\nSet-Cookie: a=b')).status, 500);
    assert.equal((await get('falsch', 'a".pdf')).headers.get('content-disposition'), 'attachment; filename="a".pdf"');

    // Bibliothek: jeder Name ergibt einen gültigen Header.
    const umlaut = await get('richtig', 'Łódź Bericht.pdf');
    assert.equal(umlaut.status, 200);
    assert.equal(umlaut.headers.get('content-disposition'),
        `attachment; filename="??d? Bericht.pdf"; filename*=UTF-8''%C5%81%C3%B3d%C5%BA%20Bericht.pdf`);
    assert.equal((await get('richtig', 'a".pdf')).headers.get('content-disposition'), 'attachment; filename="a\\".pdf"');
    assert.equal((await get('richtig', '../../etc/passwd')).headers.get('content-disposition'), 'attachment; filename=passwd');
    const crlf = await get('richtig', 'x\r\nSet-Cookie: a=b');
    assert.equal(crlf.status, 200);
    assert.equal(crlf.headers.get('set-cookie'), null, 'kein eingeschleuster Header');

    // Ein HTML-Upload wird heruntergeladen, nicht angezeigt; falls doch: Sandbox.
    const html = await get('richtig', 'seite.html');
    assert.match(html.headers.get('content-disposition') ?? '', /^attachment;/);
    assert.equal(html.headers.get('content-security-policy'), 'sandbox');
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff');

    server.close();
    console.log('ok: Template-String wirft bei Umlaut/CRLF, Bibliothek liefert gültige Header, Uploads als attachment');
}
