/*
 * Abmelden mit einem Klick für Newsletter-Mails (List-Unsubscribe + List-Unsubscribe-Post, RFC 8058)
 * Wozu:      Mail-Programme wie Gmail können dann einen eigenen „Abmelden“-Knopf zeigen und schicken selbst einen
 *            POST an den Server. Google verlangt das für Marketing- und Abo-Mails von Absendern mit mehr als 5000
 *            Mails am Tag; Abmeldungen müssen binnen 48 Stunden greifen.
 * Ablauf:    1. Pro Empfänger eine HTTPS-URL, die ihn eindeutig bestimmt (RFC 8058: die URL muss Empfänger und Liste
 *               enthalten, das Mail-Programm fragt nichts nach). Hier: Abonnenten-ID + HMAC, keine Token-Tabelle.
 *            2. Header in jede Newsletter-Mail:
 *                 List-Unsubscribe: <https://…/abmelden/<id>.<hmac>>
 *                 List-Unsubscribe-Post: List-Unsubscribe=One-Click
 *            3. POST auf die URL (Body „List-Unsubscribe=One-Click“, form-urlencoded): sofort abmelden, 200,
 *               keine Weiterleitung (RFC 8058: POST mit Redirect funktioniert nicht verlässlich).
 *            4. GET auf dieselbe URL (Link im Mail-Text, auch Link-Scanner!) ändert nichts: nur eine Seite mit Knopf,
 *               der denselben POST auslöst.
 * Fallen:    - RFC 8058 verlangt eine gültige DKIM-Signatur, deren h= beide Header enthält. Ohne das zeigen
 *              Mail-Programme den Knopf nicht. Beim Versanddienst prüfen (rohe Mail ansehen: h=…list-unsubscribe:
 *              list-unsubscribe-post…).
 *            - Der POST kommt ohne Cookies und ohne Anmeldung: der Endpunkt darf weder Session noch CSRF-Token
 *              verlangen. Schutz ist allein die HMAC in der URL.
 *            - Abmelden muss idempotent sein (Mail-Programme wiederholen), und eine unbekannte ID darf nicht verraten,
 *              ob es sie gab: immer dieselbe Antwort.
 * Herkunft:  RFC 8058 (IETF), Google „Email sender guidelines“ (support.google.com/a/answer/81126); eigener Code.
 *            Ergänzt backend/mail-dokumente/newsletter-double-opt-in-per-knopf.
 * Braucht:   Node 22 (node:http, node:crypto, fetch). Im Projekt: Mail-Bibliothek, die eigene Header erlaubt
 *            (nodemailer: `headers` bzw. `list: { unsubscribe: … }`), dazu den Header List-Unsubscribe-Post.
 * Starten:   node abmelden-mit-einem-klick-rfc8058.ts
 * Geprüft:   ja, am 2026-12-03 mit `node abmelden-mit-einem-klick-rfc8058.ts` (Node 22.23): POST wie Gmail meldet ab,
 *            zweiter POST gleiches Ergebnis, GET meldet nicht ab, gefälschte HMAC und fremde ID → gleiche Antwort,
 *            nichts geändert; und `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler
 *            --types node`. Echter Versand mit DKIM nicht.
 */
import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

// Geheimnis aus der Umgebung (z. B. UNSUBSCRIBE_SECRET, 32+ zufällige Byte); hier fest für die Demo
const SECRET = process.env.UNSUBSCRIBE_SECRET ?? 'demo-geheimnis-nur-zum-testen-0123456789';

const mac = (id: string) => createHmac('sha256', SECRET).update(`abmelden:${id}`).digest('base64url');

/** URL für einen Abonnenten (id ohne Punkt, z. B. UUID). */
export function unsubscribeUrl(base: string, id: string): string {
  return `${base}/abmelden/${encodeURIComponent(id)}.${mac(id)}`;
}

/** Die zwei Header für jede Newsletter-Mail. */
export function listUnsubscribeHeaders(url: string): Record<string, string> {
  return { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

/** Token aus der URL prüfen → id oder null (zeitkonstanter Vergleich). */
export function verify(token: string): string | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = decodeURIComponent(token.slice(0, dot));
  const given = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(mac(id));
  return given.length === want.length && timingSafeEqual(given, want) ? id : null;
}

// --- Demo: Abonnenten im Speicher, Server auf einem freien Port ---
const subscribers = new Set(['a1b2', 'c3d4']);
const DONE = 'Du bist abgemeldet.';

const server = createServer((req, res) => {
  const m = /^\/abmelden\/([^/?#]+)$/.exec(req.url ?? '');
  if (!m) { res.writeHead(404).end(); return; }
  const id = verify(m[1]);
  if (req.method === 'GET') {
    // ändert nichts: Link-Scanner rufen GET auf. Knopf schickt denselben POST wie Gmail.
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
      `<form method="post"><input type="hidden" name="List-Unsubscribe" value="One-Click"><button>Abmelden</button></form>`);
    return;
  }
  if (req.method !== 'POST') { res.writeHead(405, { allow: 'GET, POST' }).end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
  req.on('end', () => {
    // Body ist bei Gmail „List-Unsubscribe=One-Click“; ob er fehlt, ist egal, die URL allein entscheidet
    if (id) subscribers.delete(id);
    // immer dieselbe Antwort: verrät nicht, ob die ID existierte oder die HMAC stimmte; kein Redirect
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(DONE);
  });
});

await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const gmailPost = (url: string) => fetch(url, {
  method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click',
});

const url = unsubscribeUrl(base, 'a1b2');
const headers = listUnsubscribeHeaders(url);
assert.equal(headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
assert.match(headers['List-Unsubscribe'], /^<http.*\/abmelden\/a1b2\.[\w-]+>$/);

// GET (Link-Scanner) ändert nichts
assert.equal((await fetch(url)).status, 200);
assert.ok(subscribers.has('a1b2'));

// POST wie Gmail: abgemeldet, 200, kein Redirect; Wiederholung gleich
let r = await gmailPost(url);
assert.equal(r.status, 200); assert.equal(await r.text(), DONE);
assert.ok(!subscribers.has('a1b2'));
r = await gmailPost(url);
assert.equal(r.status, 200); assert.equal(await r.text(), DONE);

// gefälschte HMAC oder fremde ID: gleiche Antwort, nichts passiert
const forged = `${base}/abmelden/c3d4.${mac('a1b2')}`;
r = await gmailPost(forged);
assert.equal(r.status, 200); assert.equal(await r.text(), DONE);
assert.ok(subscribers.has('c3d4'));

server.close();
console.log('ok: Header, GET ohne Wirkung, POST meldet ab (idempotent), gefälschte HMAC ohne Wirkung und ohne Unterschied');
