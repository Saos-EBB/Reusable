/*
 * Login für eine kleine Serverless-Seite: Passwort pro Person aus env, HMAC-signiertes Cookie
 *
 * Wozu:      Eine private Seite für eine Handvoll Leute (Familie, Verein) braucht einen Login, aber keine
 *            Datenbank, keine Registrierung, kein Session-Speicher. Serverless-Funktionen haben ohnehin keinen
 *            Speicher zwischen zwei Aufrufen. Lösung: Passwörter in einer env-Variablen, die Sitzung steckt
 *            vollständig in einem signierten Cookie.
 * Ablauf:    1. SITE_PASSWORDS="Name:Passwort,Name2:Passwort2" → Map Person → Passwort.
 *            2. POST /api/login {password}: zeitkonstant mit jedem Passwort vergleichen. Treffer: Cookie
 *               `base64url(name).ablauf.hmac(name.ablauf)` setzen. Kein Treffer: 3 s warten, 401, sonst nichts.
 *            3. Jeder andere Endpunkt ruft person(req): Signatur prüfen, Ablauf prüfen, Name noch in der Liste?
 *               Die Person kommt IMMER aus dem Cookie, nie aus dem Formular oder der URL.
 * Herkunft:  eigenes Projekt (privat): web/api/_sitzung.js, web/api/login.js, web/api/wer.js
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23). Gedacht für Vercel Functions (req.body ist dort
 *            schon geparstes JSON, res hat status()/json()).
 * Starten:   node hmac-cookie-session-serverless.js   (schneller: FAIL_DELAY_MS=50 node …, sonst wartet die Demo 3 s)
 * Geprüft:   ja, am 2026-11-15 mit `node hmac-cookie-session-serverless.js` (Demo mit nachgebautem req/res,
 *            nicht auf Vercel selbst)
 *
 * Aufteilung bei Vercel: Jede Datei in /api ist ein Endpunkt, AUSSER ihr Name beginnt mit `_`.
 *   api/_session.js  → people(), safeEqual(), setSession(), person()   (Helfer, kein Endpunkt)
 *   api/login.js     → export default login
 *   api/whoami.js    → export default whoami
 * Hier steht alles in einer Datei, damit das Beispiel allein läuft.
 *
 * Grenzen: Im Passwort sind Doppelpunkte erlaubt, KEINE Kommas (das Komma trennt die Einträge); ein Eintrag ohne
 * "Name:Passwort" lässt people() mit Fehler scheitern, statt still zu kürzen.
 * Ein Passwort identifiziert zugleich die Person, also müssen alle Passwörter verschieden sein.
 * Die 3-s-Wartezeit bei falschem Passwort ist KEINE echte Bremse: es gibt keinen Zähler, parallele Anfragen
 * warten jede für sich und umgehen sie vollständig (bei Serverless läuft die Wartezeit sogar auf Kosten des
 * Betreibers). Gegen Durchprobieren zusätzlich das Rate-Limit der Plattform einschalten (z. B. Vercel Firewall)
 * und lange Passwörter vergeben.
 * Passwörter stehen im Klartext in der env-Variablen. Für wenige vertraute Leute in Ordnung, für mehr nicht.
 */
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const COOKIE = 'session';
const MAX_AGE_S = 180 * 24 * 3600; // ein halbes Jahr eingeloggt
const FAIL_DELAY_MS = Number(process.env.FAIL_DELAY_MS ?? 3000);

/** "Opa:geheim,Oma:auchgeheim" → Map. Bei jedem Aufruf neu gelesen: eine geänderte Liste gilt sofort. */
export function people() {
  const list = new Map();
  for (const pair of (process.env.SITE_PASSWORDS || '').split(',')) {
    if (!pair.trim()) continue; // leere Liste oder Komma am Ende
    const i = pair.indexOf(':'); // nur am ersten Doppelpunkt trennen, das Passwort darf welche enthalten
    const name = pair.slice(0, i).trim();
    const password = pair.slice(i + 1).trim();
    // Laut scheitern statt still zu kürzen: ein Passwort mit Komma ("geheim,mit,komma") würde sonst am
    // Komma abgeschnitten und der schwächere Rest gälte als Passwort; die Reststücke haben keinen Doppelpunkt.
    if (i <= 0 || !name || !password) {
      throw new Error('SITE_PASSWORDS: Eintrag ohne "Name:Passwort" (steht ein Komma im Passwort? Kommas sind nicht erlaubt)');
    }
    list.set(name, password);
  }
  return list;
}

/**
 * Zeitkonstanter Vergleich. timingSafeEqual wirft bei ungleich langen Puffern, und ein vorheriger
 * Längenvergleich würde die Länge des Passworts verraten. Beide Seiten zu hashen macht sie gleich lang.
 */
export function safeEqual(a, b) {
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function sign(payload) {
  const secret = process.env.SESSION_SECRET;
  // Ohne diese Prüfung wirft createHmac bei fehlender Variable einen TypeError mitten im Request.
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET fehlt oder ist kürzer als 32 Zeichen');
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

export function setSession(res, name) {
  // Der Ablauf steht mit in der Signatur. Max-Age allein ist nur eine Bitte an den Browser:
  // ein kopiertes Cookie würde sonst für immer gelten. (Das Original hatte nur Max-Age.)
  const payload = `${Buffer.from(name).toString('base64url')}.${Math.floor(Date.now() / 1000) + MAX_AGE_S}`;
  res.setHeader(
    'Set-Cookie',
    // HttpOnly: kein Script liest es. Secure: nur über https (auf localhost lassen Browser es trotzdem zu).
    // SameSite=Strict: fremde Seiten können keine Requests mit dem Cookie auslösen → kein CSRF-Token nötig.
    `${COOKIE}=${payload}.${sign(payload)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE_S}`,
  );
}

/** Person aus dem Cookie oder null. */
export function person(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)session=([\w-]+)\.(\d+)\.([\w-]+)/);
  if (!match) return null;
  const [, encodedName, expires, signature] = match;
  if (!safeEqual(signature, sign(`${encodedName}.${expires}`))) return null;
  if (Number(expires) < Date.now() / 1000) return null;
  const name = Buffer.from(encodedName, 'base64url').toString();
  // Wer aus SITE_PASSWORDS gelöscht wurde, fliegt trotz gültiger Signatur raus. Das ist der einzige
  // Weg, eine einzelne Sitzung zu beenden (alle auf einmal: SESSION_SECRET wechseln).
  return people().has(name) ? name : null;
}

// ---- Endpunkt: POST /api/login --------------------------------------------------------------------------
export async function login(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const input = String(req.body?.password ?? '');
  let found = null;
  // Kein vorzeitiges return: immer alle vergleichen, damit die Antwortzeit nicht verrät, an welcher
  // Stelle der Liste das Passwort steht.
  for (const [name, password] of people()) {
    if (safeEqual(input, password) && found === null) found = name;
  }
  if (found !== null) {
    setSession(res, found);
    return res.status(200).json({ person: found });
  }
  // Bremse gegen Durchprobieren, ohne Zähler (für den bräuchte man einen Speicher). Und keinerlei
  // Hinweis im Body, ob es "fast" gepasst hat.
  await new Promise((done) => setTimeout(done, FAIL_DELAY_MS));
  res.status(401).end();
}

// ---- Endpunkt: GET /api/whoami --------------------------------------------------------------------------
// Die Seite fragt beim Laden, ob sie das Passwortfeld überspringen kann (das Cookie ist HttpOnly,
// JavaScript im Browser kann es nicht selbst ansehen).
export function whoami(req, res) {
  const name = person(req);
  if (!name) return res.status(401).end();
  res.status(200).json({ person: name });
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  process.env.SITE_PASSWORDS = 'Opa:geheim:mit:doppelpunkt, Oma:auchgeheim';
  process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');

  // Nachbau des Vercel-res, gerade genug für die zwei Handler.
  const fakeRes = () => ({
    code: 0, body: undefined, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  });
  const call = async (handler, req) => { const res = fakeRes(); await handler({ headers: {}, ...req }, res); return res; };
  const cookieOf = (res) => res.headers['Set-Cookie'].split(';')[0];

  assert.deepEqual([...people()], [['Opa', 'geheim:mit:doppelpunkt'], ['Oma', 'auchgeheim']]);
  // Komma im Passwort: Fehler statt stillem Kürzen auf "geheim".
  const saved = process.env.SITE_PASSWORDS;
  process.env.SITE_PASSWORDS = 'Opa:geheim,mit,komma';
  assert.throws(() => people(), /Kommas sind nicht erlaubt/);
  process.env.SITE_PASSWORDS = 'Opa:geheim, ';
  assert.deepEqual([...people()], [['Opa', 'geheim']]); // Leerstück am Ende stört nicht
  process.env.SITE_PASSWORDS = saved;

  // Falsches Passwort: 401 ohne Body und ohne Cookie, mit Wartezeit.
  const t0 = Date.now();
  const wrong = await call(login, { method: 'POST', body: { password: 'auchgeheim ' + 'x' } });
  assert.equal(wrong.code, 401);
  assert.equal(wrong.body, undefined);
  assert.equal(wrong.headers['Set-Cookie'], undefined);
  assert.ok(Date.now() - t0 >= FAIL_DELAY_MS - 5);

  // Richtiges Passwort → Cookie mit den Schutz-Attributen.
  const ok = await call(login, { method: 'POST', body: { password: 'auchgeheim' } });
  assert.deepEqual(ok.body, { person: 'Oma' });
  assert.match(ok.headers['Set-Cookie'], /HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
  const cookie = cookieOf(ok);

  // Das Cookie weist die Person aus, auch neben anderen Cookies.
  assert.deepEqual((await call(whoami, { headers: { cookie: `theme=dark; ${cookie}` } })).body, { person: 'Oma' });
  assert.equal((await call(whoami, {})).code, 401);

  // Fälschen: Name austauschen, Signatur behalten → ungültig.
  const [, expires, signature] = cookie.split('=')[1].split('.');
  const forged = `session=${Buffer.from('Opa').toString('base64url')}.${expires}.${signature}`;
  assert.equal((await call(whoami, { headers: { cookie: forged } })).code, 401);
  // Ablauf verlängern → Signatur passt nicht mehr.
  const extended = cookie.replace(`.${expires}.`, `.${Number(expires) + 1}.`);
  assert.equal((await call(whoami, { headers: { cookie: extended } })).code, 401);

  // Aus der Liste gelöscht → trotz gültigem Cookie draußen.
  process.env.SITE_PASSWORDS = 'Opa:geheim:mit:doppelpunkt';
  assert.equal((await call(whoami, { headers: { cookie } })).code, 401);

  assert.equal((await call(login, { method: 'GET' })).code, 405);
  console.log('ok: Login, signiertes Cookie, Fälschung erkannt, gelöschte Person abgewiesen');
}
