/*
 * Newsletter-Double-Opt-in: Bestätigen und Abmelden per POST-Knopf statt per Link
 * Wozu:      Mail-Programme und Virenscanner (Outlook Safe Links, Gmail-Proxy, Firmen-Gateways) rufen Links in
 *            eingehenden Mails selbst auf, um sie zu prüfen. Bestätigt schon der GET auf den Link, ist jede
 *            eingetragene Adresse "bestätigt", auch fremde (Double-Opt-in wertlos), und ein Abmelde-Link meldet
 *            Leute ab, die nie geklickt haben.
 * Ablauf:    1. Anmeldung: Zufalls-Token (24 Byte) speichern, Mail mit zwei Links auf EINE statische Seite:
 *               /newsletter.html?token=…&a=confirm bzw. &a=unsubscribe. Antwort immer gleich (keine Enumeration).
 *            2. Die Seite tut beim Laden nichts. Sie zeigt einen Knopf; erst der Klick schickt POST mit dem Token.
 *            3. POST /confirm setzt confirmed = true (confirmed_at nur beim ersten Mal, Nachweis fürs Opt-in).
 *               POST /unsubscribe löscht die Zeile. Unbekanntes Token → 404 "Link ungültig oder schon abgemeldet".
 *            4. Das Token bleibt nach dem Bestätigen gültig: es ist zugleich der Abmelde-Schlüssel für jede
 *               spätere Newsletter-Mail.
 * Herkunft:  myWebLib: skeletons/s2-product/api/src/modules/newsletter.module.ts, api/src/mail.service.ts
 *            (newsletterConfirm), web/src/newsletter.ts, api/migrations/002_newsletter_optin.sql
 * Braucht:   Node 22 (node:http, fetch). Im Projekt: NestJS-Controller + PostgreSQL; Tabelle siehe SCHEMA unten.
 * Starten:   node newsletter-double-opt-in-per-knopf.ts
 * Geprüft:   ja, am 2026-12-02 mit `node newsletter-double-opt-in-per-knopf.ts` (Node 22.23, Server und Store im
 *            Speicher) und tsc --noEmit --strict. Seite und SQL nicht im Browser bzw. gegen eine DB.
 *
 * Hinweise:
 * - Das Mail-Limit pro Adresse (Mail-Bombe gegen fremde Adressen) steht in
 *   backend/lastschutz-robustheit/oeffentliches-formular-absichern (*.mail-limits.sql), hier weggelassen.
 * - Für echte Newsletter-Mails zusätzlich die Header List-Unsubscribe: <https://…/api/newsletter/unsubscribe?token=…>
 *   und List-Unsubscribe-Post: List-Unsubscribe=One-Click (RFC 8058). Das ist ein POST vom Mail-Programm selbst,
 *   also kein Scanner-Problem; der Endpunkt muss dafür das Token auch aus der Query nehmen.
 * - Unbestätigte Einträge nach z. B. 30 Tagen löschen (Datensparsamkeit), per Cron.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export const SCHEMA = `
    CREATE TABLE subscribers (
        email        text PRIMARY KEY,
        token        text NOT NULL UNIQUE,
        confirmed    boolean NOT NULL DEFAULT false,
        confirmed_at timestamptz,            -- Nachweis: wann bestätigt (bleibt beim zweiten Klick unverändert)
        last_sent_at timestamptz
    );`;
// SQL im Projekt:
//   confirm:     UPDATE subscribers SET confirmed = true, confirmed_at = coalesce(confirmed_at, now()) WHERE token = $1 RETURNING email
//   unsubscribe: DELETE FROM subscribers WHERE token = $1 RETURNING email

type Sub = { email: string; token: string; confirmed: boolean; confirmedAt: Date | null };
const subs = new Map<string, Sub>();   // nach Token
const outbox: { to: string; confirmUrl: string; unsubscribeUrl: string }[] = [];

/** Die statische Seite hinter den Links. Beim Laden passiert nichts außer Text und Knopf. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Newsletter</title>
<p data-msg>…</p><button data-act hidden></button>
<script type="module">
const q = new URLSearchParams(location.search);
const token = q.get('token') ?? '', confirm = q.get('a') !== 'unsubscribe';
const msg = document.querySelector('[data-msg]'), btn = document.querySelector('[data-act]');
if (!token) msg.textContent = 'Der Link ist unvollständig. Öffne ihn bitte direkt aus der Mail.';
else {
  msg.textContent = confirm ? 'Ein Klick noch, dann bist du dabei.' : 'Hier meldest du dich vom Newsletter ab.';
  btn.textContent = confirm ? 'Anmeldung bestätigen' : 'Abmelden';
  btn.hidden = false;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const r = await fetch('/api/newsletter/' + (confirm ? 'confirm' : 'unsubscribe'), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    msg.textContent = r.ok ? (confirm ? 'Danke, du bist eingetragen.' : 'Du bist abgemeldet.') : 'Link ungültig oder schon abgemeldet.';
    btn.hidden = r.ok; btn.disabled = false;
  });
}
</script>`;

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw new Error('zu groß'); }
    try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
}

export function handler(publicUrl: string) {
    return async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', publicUrl);
        const send = (status: number, body = '', type = 'text/plain') => { res.writeHead(status, { 'content-type': type }).end(body); };

        if (req.method === 'GET' && url.pathname === '/newsletter.html') return send(200, PAGE, 'text/html; charset=utf-8');
        if (req.method !== 'POST') return send(404);
        const body = await readJson(req);
        const token = typeof body.token === 'string' ? body.token : '';

        switch (url.pathname) {
            case '/api/newsletter': {
                const email = String(body.email ?? '').trim().toLowerCase();
                if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(400);
                const existing = [...subs.values()].find((s) => s.email === email);
                if (!existing?.confirmed) {
                    if (existing) subs.delete(existing.token);
                    const t = randomBytes(24).toString('base64url');
                    subs.set(t, { email, token: t, confirmed: false, confirmedAt: null });
                    const base = `${publicUrl}/newsletter.html?token=${encodeURIComponent(t)}`;
                    outbox.push({ to: email, confirmUrl: `${base}&a=confirm`, unsubscribeUrl: `${base}&a=unsubscribe` });
                }
                return send(204);   // immer gleich, auch wenn schon bestätigt
            }
            case '/api/newsletter/confirm': {
                const s = subs.get(token);
                if (!s) return send(404, 'Link ungültig oder schon abgemeldet');
                s.confirmed = true;
                s.confirmedAt ??= new Date();
                return send(204);
            }
            case '/api/newsletter/unsubscribe':
                return send(subs.delete(token) ? 204 : 404);
            default:
                return send(404);
        }
    };
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const server = createServer();
    server.listen(0);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    server.on('request', handler(base));
    const post = (path: string, body: object) =>
        fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    assert.equal((await post('/api/newsletter', { email: 'Leser@Example.org' })).status, 204);
    const mail = outbox.at(-1)!;
    const token = new URL(mail.confirmUrl).searchParams.get('token')!;

    // Der Link-Scanner ruft beide Links per GET auf: Seite kommt, aber nichts ändert sich.
    for (const link of [mail.confirmUrl, mail.unsubscribeUrl]) {
        const r = await fetch(link);
        assert.equal(r.status, 200);
        assert.match(await r.text(), /<button data-act hidden>/);
    }
    assert.equal(subs.get(token)?.confirmed, false, 'GET bestätigt nicht');
    assert.ok(subs.has(token), 'GET meldet nicht ab');

    // Der Mensch klickt den Knopf: POST.
    assert.equal((await post('/api/newsletter/confirm', { token })).status, 204);
    const first = subs.get(token)!.confirmedAt;
    assert.equal((await post('/api/newsletter/confirm', { token })).status, 204);
    assert.equal(subs.get(token)!.confirmedAt, first, 'Zeitpunkt des ersten Bestätigens bleibt');

    // Erneute Anmeldung einer bestätigten Adresse: gleiche Antwort, keine neue Mail.
    const mails = outbox.length;
    assert.equal((await post('/api/newsletter', { email: 'leser@example.org' })).status, 204);
    assert.equal(outbox.length, mails);

    // Abmelden per POST, danach ist das Token tot.
    assert.equal((await post('/api/newsletter/unsubscribe', { token })).status, 204);
    assert.equal((await post('/api/newsletter/unsubscribe', { token })).status, 404);
    assert.equal((await post('/api/newsletter/confirm', { token: 'erfunden' })).status, 404);

    server.close();
    console.log('ok: GET (Scanner) ändert nichts, Bestätigen und Abmelden nur per POST-Knopf');
}
