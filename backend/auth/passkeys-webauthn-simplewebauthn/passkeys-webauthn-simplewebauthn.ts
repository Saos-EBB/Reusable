/*
 * Anmelden mit Passkeys (WebAuthn) über @simplewebauthn: registrieren und ohne Benutzernamen anmelden
 * Wozu:      Kein Passwort, das geleakt, erraten oder auf einer nachgebauten Seite abgefischt werden kann: der
 *            Passkey ist an die Domain (rpID) gebunden, der private Schlüssel verlässt das Gerät nie, der Server
 *            speichert nur den öffentlichen. Gut als Zweitweg neben Passwort+TOTP oder als einziger Weg für Admins.
 * Ablauf:    Registrieren (eingeloggt oder bei der Kontoanlage):
 *              1. POST /register/options → generateRegistrationOptions (residentKey 'required' = auffindbarer
 *                 Passkey, Anmeldung später ohne Namen). Challenge in der Server-Session merken.
 *              2. Browser: startRegistration({ optionsJSON }) → Gerät fragt Fingerabdruck/PIN.
 *              3. POST /register/verify → verifyRegistrationResponse mit erwarteter Challenge, Origin und rpID.
 *                 Gespeichert wird credential.id, credential.publicKey, counter, transports, Benutzer-ID.
 *            Anmelden:
 *              4. POST /login/options → generateAuthenticationOptions ohne allowCredentials (das Gerät bietet
 *                 passende Passkeys selbst an). Challenge in die Session.
 *              5. Browser: startAuthentication({ optionsJSON }).
 *              6. POST /login/verify → Passkey per response.id suchen, verifyAuthenticationResponse, newCounter
 *                 speichern, Session als angemeldet markieren.
 * Fallen:    - Challenge nur einmal gültig und kurz (hier 5 min): nach jeder Prüfung aus der Session löschen.
 *            - rpID = Domain ohne Schema/Port, Origin = genaue https-Adresse. Passkeys einer Domain funktionieren
 *              nicht auf einer anderen (Umzug der Domain = neue Passkeys).
 *            - Benutzer-ID für WebAuthn zufällig (nicht die Mail): sie liegt im Gerät des Nutzers.
 *            - Zähler: steigt er nicht, obwohl er vorher > 0 war, kann der Schlüssel geklont sein; die Bibliothek
 *              wirft dann. Viele Plattform-Passkeys senden immer 0, das ist erlaubt.
 *            - Immer einen zweiten Weg zurück ins Konto anbieten (zweiter Passkey, Wiederherstellungscodes).
 *            - localhost gilt als sichere Herkunft, sonst nur https.
 * Herkunft:  @simplewebauthn/server 14.1.0 und @simplewebauthn/browser 14.0.0 (beide MIT). Eigener Code drumherum.
 * Braucht:   Node 22, `npm i @simplewebauthn/server @simplewebauthn/browser`. Im Projekt: Sessions (Cookie
 *            HttpOnly, SameSite, Secure) und eine Tabelle passkeys(id text primary key, user_id, public_key bytea,
 *            counter bigint, transports text[], created_at).
 * Starten:   node passkeys-webauthn-simplewebauthn.ts  → http://localhost:8787 (Speicher nur im RAM)
 *            Browser-Test ohne echtes Gerät: node passkeys-webauthn-simplewebauthn.pruefen.mjs (Playwright,
 *            virtueller Authenticator über das Chrome-DevTools-Protokoll).
 * Geprüft:   ja, am 2026-12-03 mit dem Prüfskript (Chrome for Testing 158 headless, virtueller CTAP2-Authenticator mit
 *            Fingerabdruck): registrieren → abmelden → mit Passkey anmelden → /me zeigt den Nutzer; zweite Anmeldung
 *            mit derselben Challenge (Wiederholung) wird abgelehnt. tsc --strict ohne Fehler.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse, type WebAuthnCredential,
} from '@simplewebauthn/server';

const PORT = Number(process.env.PORT ?? 8787);
const RP_ID = process.env.RP_ID ?? 'localhost';                 // Domain, z. B. kunde.at
const ORIGIN = process.env.ORIGIN ?? `http://localhost:${PORT}`; // genaue Herkunft, z. B. https://kunde.at
const CHALLENGE_TTL_MS = 5 * 60_000;

// --- Speicher (im Projekt: Datenbank) ---
interface User { id: string; name: string; webauthnId: Uint8Array<ArrayBuffer> }
interface Passkey extends WebAuthnCredential { userId: string }
interface Session { userId?: string; pendingUser?: User; challenge?: { value: string; until: number } }
const users = new Map<string, User>();
const passkeys = new Map<string, Passkey>(); // Schlüssel: credential.id (base64url)
const sessions = new Map<string, Session>();

function session(req: IncomingMessage, res: ServerResponse): Session {
  const sid = /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (sid && sessions.has(sid)) return sessions.get(sid)!;
  const id = randomBytes(24).toString('base64url');
  sessions.set(id, {});
  const secure = ORIGIN.startsWith('https:') ? '; Secure' : '';
  res.setHeader('set-cookie', `sid=${id}; HttpOnly; SameSite=Strict; Path=/${secure}`);
  return sessions.get(id)!;
}

/** Challenge genau einmal herausgeben: danach ist sie weg, auch wenn die Prüfung scheitert. */
function takeChallenge(s: Session): string {
  const c = s.challenge;
  s.challenge = undefined;
  if (!c || c.until < Date.now()) throw new Error('Challenge fehlt oder abgelaufen');
  return c.value;
}

async function readJson(req: IncomingMessage): Promise<any> {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 64_000) throw new Error('zu groß'); }
  return body ? JSON.parse(body) : {};
}

const routes: Record<string, (s: Session, body: any) => Promise<unknown>> = {
  // Demo: Konto anlegen und gleich einen Passkey registrieren. Im Projekt: nur für angemeldete Nutzer.
  async '/register/options'(s, body) {
    const name = String(body.name ?? '').trim().slice(0, 64);
    if (!name) throw new Error('Name fehlt');
    const user: User = { id: randomBytes(12).toString('hex'), name, webauthnId: new Uint8Array(randomBytes(32)) };
    s.pendingUser = user;
    const options = await generateRegistrationOptions({
      rpName: 'Demo', rpID: RP_ID, userName: name, userID: user.webauthnId,
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      // schon vorhandene Passkeys dieses Nutzers ausschließen (hier: neuer Nutzer, also keine)
      excludeCredentials: [],
    });
    s.challenge = { value: options.challenge, until: Date.now() + CHALLENGE_TTL_MS };
    return options;
  },
  async '/register/verify'(s, body) {
    const expectedChallenge = takeChallenge(s);
    const user = s.pendingUser;
    if (!user) throw new Error('keine Registrierung offen');
    const v = await verifyRegistrationResponse({ response: body, expectedChallenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID });
    if (!v.verified) throw new Error('nicht bestätigt');
    const { credential } = v.registrationInfo;
    users.set(user.id, user);
    passkeys.set(credential.id, { ...credential, userId: user.id });
    s.pendingUser = undefined;
    s.userId = user.id;
    return { ok: true };
  },
  async '/login/options'(s) {
    const options = await generateAuthenticationOptions({ rpID: RP_ID, userVerification: 'preferred' });
    s.challenge = { value: options.challenge, until: Date.now() + CHALLENGE_TTL_MS };
    return options;
  },
  async '/login/verify'(s, body) {
    const expectedChallenge = takeChallenge(s);
    const pk = passkeys.get(String(body.id));
    if (!pk) throw new Error('Passkey unbekannt');
    const v = await verifyAuthenticationResponse({
      response: body, expectedChallenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID, credential: pk,
    });
    if (!v.verified) throw new Error('nicht bestätigt');
    pk.counter = v.authenticationInfo.newCounter;
    s.userId = pk.userId;
    return { ok: true };
  },
  async '/logout'(s) { s.userId = undefined; return { ok: true }; },
  async '/me'(s) { return { user: s.userId ? users.get(s.userId)?.name ?? null : null }; },
};

// Browser-Teil der Bibliothek als eine Datei (UMD, setzt window.SimpleWebAuthnBrowser)
const require = createRequire(import.meta.url);
const browserLib = readFileSync(require.resolve('@simplewebauthn/browser').replace(/script[/\\]index\.js$/, 'dist/bundle/index.umd.min.js'));

const PAGE = `<!doctype html><meta charset="utf-8"><title>Passkey-Demo</title>
<input id="name" value="saos"> <button id="reg">Passkey anlegen</button> <button id="login">Mit Passkey anmelden</button>
<button id="out">Abmelden</button><p id="msg" role="status"></p>
<script src="/swa.js"></script><script src="/app.js"></script>`;

// Ohne Inline-Skript, damit die CSP script-src 'self' bleiben kann
const APP = `const { startRegistration, startAuthentication } = SimpleWebAuthnBrowser;
const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b ?? {}) })
  .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; });
const show = async (t) => { document.getElementById('msg').textContent = t + ' | angemeldet als: ' + ((await post('/me')).user ?? '-'); };
document.getElementById('reg').onclick = async () => {
  try { const o = await post('/register/options', { name: document.getElementById('name').value });
    await post('/register/verify', await startRegistration({ optionsJSON: o })); await show('registriert'); }
  catch (e) { await show('Fehler: ' + e.message); } };
document.getElementById('login').onclick = async () => {
  try { const o = await post('/login/options');
    await post('/login/verify', await startAuthentication({ optionsJSON: o })); await show('angemeldet'); }
  catch (e) { await show('Fehler: ' + e.message); } };
document.getElementById('out').onclick = async () => { await post('/logout'); await show('abgemeldet'); };`;

const server = createServer(async (req, res) => {
  res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('x-content-type-options', 'nosniff');
  const s = session(req, res);
  if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE); return; }
  if (req.method === 'GET' && req.url === '/swa.js') { res.writeHead(200, { 'content-type': 'text/javascript' }).end(browserLib); return; }
  if (req.method === 'GET' && req.url === '/app.js') { res.writeHead(200, { 'content-type': 'text/javascript' }).end(APP); return; }
  const route = req.method === 'POST' && req.url ? routes[req.url] : undefined;
  if (!route) { res.writeHead(404).end(); return; }
  try {
    const out = await route(s, await readJson(req));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    // Details ins Log, nach außen nur allgemein
    console.warn(`${req.url}: ${(e as Error).message}`);
    res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Passkey-Vorgang fehlgeschlagen' }));
  }
});
server.listen(PORT, () => console.log(`Passkey-Demo auf ${ORIGIN}`));
