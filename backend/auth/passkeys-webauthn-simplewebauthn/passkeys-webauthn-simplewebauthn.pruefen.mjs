// Prüfskript zur Passkey-Demo: startet den Server, öffnet Chrome mit einem virtuellen Authenticator
// (Chrome DevTools Protocol, Domain "WebAuthn") und spielt registrieren → abmelden → anmelden durch.
// Braucht: playwright (npm i playwright) und Chrome/Chromium; CHROME=/pfad/zu/chrome setzt ein eigenes Programm.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const PORT = 8787;
const server = spawn(process.execPath, [new URL('./passkeys-webauthn-simplewebauthn.ts', import.meta.url).pathname], {
  env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Passkey-Demo') && r()));

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(`http://localhost:${PORT}/`);
  const msg = async () => page.locator('#msg').textContent();
  const click = async (id, want) => {
    await page.click(id);
    await page.waitForFunction((w) => document.getElementById('msg').textContent.includes(w), want, { timeout: 10_000 });
  };

  await click('#reg', 'registriert');
  assert.match(await msg(), /angemeldet als: saos/);
  await click('#out', 'abgemeldet');
  assert.match(await msg(), /angemeldet als: -/);
  await click('#login', 'angemeldet |');
  assert.match(await msg(), /angemeldet als: saos/);

  // Wiederholung: eine abgefangene Antwort mit derselben Challenge darf nicht ein zweites Mal gelten
  const replay = await page.evaluate(async () => {
    const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b ?? {}) });
    await post('/logout');
    const o = await (await post('/login/options')).json();
    const answer = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: o });
    const first = (await post('/login/verify', answer)).status;
    await post('/logout');
    const second = (await post('/login/verify', answer)).status;
    return { first, second };
  });
  assert.deepEqual(replay, { first: 200, second: 400 });
  console.log('ok: registrieren, abmelden, mit Passkey anmelden; wiederholte Antwort abgelehnt');
} finally {
  await browser.close();
  server.kill();
}
