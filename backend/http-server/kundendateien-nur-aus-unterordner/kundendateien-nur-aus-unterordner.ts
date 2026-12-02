/*
 * Öffentliche Kunden-Dateien nur aus einem Unterordner: Namens-Regex, dotfiles 'deny', eigene CSP je Datei
 * Wozu:      Pro Kunde gibt es einen Ordner mit Konfiguration, Logo und Design-Dateien (Wandbild, Schrift, eigenes
 *            Stylesheet). Im selben Ordner liegen aber auch .env, Sicherungen und die Konfig selbst. Eine Route
 *            "liefere Datei <name> aus dem Kundenordner" wird so schnell zur Download-Route für Secrets.
 * Ablauf:    1. Öffentlich ist NUR der Unterordner <kunde>/public/, nie der Kundenordner selbst.
 *            2. Der Name muss zu einer engen Regex passen: beginnt mit Buchstabe/Ziffer (kein Punkt, also keine
 *               dotfiles und kein ".."), nur [A-Za-z0-9._-], keine Schrägstriche, bekannte Endung.
 *            3. sendFile mit { root, dotfiles: 'deny' } als zweite Schranke (falls die Regex später gelockert wird).
 *            4. Content-Type aus einer festen Tabelle, nie aus der Datei geraten.
 *            5. Content-Security-Policy je Antwort: default-src 'none'. Ein direkt geöffnetes SVG mit <script>
 *               läuft dann nicht, obwohl es von der eigenen Domain kommt.
 *            6. Fehler von sendFile (fehlt, verweigert) als 404, ohne Pfad in der Antwort.
 * Herkunft:  myWebLib: skeletons/s3-shop/backend/src/common/site/site.controller.ts, site-config.ts (PUBLIC_NAME)
 * Braucht:   Node 22, npm-Paket express 4 oder 5 (+ @types/express für tsc). In NestJS derselbe Code im Controller
 *            mit @Res().
 * Starten:   npm i express && node kundendateien-nur-aus-unterordner.ts
 * Geprüft:   ja, am 2026-12-02 mit `node kundendateien-nur-aus-unterordner.ts` (Node 22.23, express 5) und
 *            tsc --noEmit --strict.
 *
 * Hinweis: Noch besser liegt public/ gar nicht neben .env, sondern wird beim Deploy getrennt gemountet
 * (siehe devops/compose-deploy). Diese Route ist die Absicherung, falls doch.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';

export const PUBLIC_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(png|jpg|jpeg|webp|svg|ico|css|woff2)$/;

const TYPES: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2',
};

export function createApp(siteDir: string) {
    const publicDir = path.join(siteDir, 'public');
    const app = express();
    app.get('/site/public/:name', (req, res) => {
        const name = req.params.name;
        if (!PUBLIC_NAME.test(name)) {
            res.status(404).end();
            return;
        }
        res.set('Content-Type', TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream');
        res.set('X-Content-Type-Options', 'nosniff');
        // Stylesheets dürfen Bilder und Schriften derselben Herkunft nachladen, sonst nichts. Kein Script.
        res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'");
        res.set('Cache-Control', 'public, max-age=3600');
        res.sendFile(name, { root: publicDir, dotfiles: 'deny' }, (err) => {
            if (err && !res.headersSent) res.status(404).end();
        });
    });
    return app;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const site = mkdtempSync(path.join(tmpdir(), 'site-'));
    mkdirSync(path.join(site, 'public'));
    mkdirSync(path.join(site, 'backups'));
    writeFileSync(path.join(site, '.env'), 'DB_PASSWORD=geheim\n');
    writeFileSync(path.join(site, 'backups', 'dump.png'), 'nicht öffentlich');
    writeFileSync(path.join(site, 'public', 'wall.png'), 'PNG');
    writeFileSync(path.join(site, 'public', '.hidden.png'), 'versteckt');
    writeFileSync(path.join(site, 'public', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

    const server = createApp(site).listen(0);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/site/public/`;
    const get = (p: string) => fetch(base + p);

    const ok = await get('wall.png');
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'PNG');
    assert.equal(ok.headers.get('content-type'), 'image/png');

    const svg = await get('logo.svg');
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-security-policy') ?? '', /default-src 'none'/, 'Script im SVG läuft nicht');

    // Alles, was aus public/ herausführt oder verborgen ist: 404, nie der Inhalt.
    for (const p of ['.env', '%2e%2e%2f.env', '..%2F.env', '..%2Fbackups%2Fdump.png', '.hidden.png', 'missing.png', 'wall.png.bak', 'x.php']) {
        const r = await get(p);
        assert.equal(r.status, 404, p);
        assert.doesNotMatch(await r.text(), /geheim|nicht öffentlich|versteckt/, p);
    }
    server.close();
    rmSync(site, { recursive: true, force: true });
    console.log('ok: nur public/, keine dotfiles, kein Pfad hinaus, CSP je Datei');
}
