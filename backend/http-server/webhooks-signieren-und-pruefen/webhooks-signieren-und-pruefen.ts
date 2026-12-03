/*
 * Webhooks signieren und prüfen nach „Standard Webhooks“ (HMAC-SHA256, Zeitstempel, Schlüsselwechsel ohne Ausfall)
 * Wozu:      Eigene Dienste schicken sich Ereignisse (Shop → Buchhaltung, Kundenseite → eigener Monitor) oder ein
 *            Kunde bekommt Webhooks von dir. Ohne Signatur kann jeder, der die URL kennt, Ereignisse einspielen;
 *            ohne Zeitstempel lässt sich eine echte, mitgeschnittene Anfrage später erneut abspielen.
 * Ablauf:    Senden: drei Header
 *              webhook-id         eindeutige Nachrichten-ID (bleibt bei Wiederholungen gleich)
 *              webhook-timestamp  Unix-Sekunden
 *              webhook-signature  "v1,<base64 HMAC-SHA256(secret, `${id}.${timestamp}.${body}`)>"
 *            Empfangen: 1. ROHEN Body nehmen (nicht JSON parsen und neu serialisieren, das ändert Bytes).
 *                       2. Zeitstempel höchstens 5 Minuten alt und nicht mehr als 5 Minuten in der Zukunft.
 *                       3. Alle "v1,…"-Einträge im Header gegen alle gültigen Schlüssel prüfen (zeitkonstant);
 *                          einer reicht. So geht ein Schlüsselwechsel ohne Ausfall: eine Weile mit altem UND neuem
 *                          Schlüssel signieren bzw. beide annehmen.
 *                       4. webhook-id als Idempotenz-Schlüssel speichern (mind. so lange wie die Toleranz), Duplikate
 *                          mit 2xx beantworten, aber nicht nochmal verarbeiten.
 *            Schlüssel: "whsec_" + base64 von 24–64 Zufallsbyte; der HMAC-Schlüssel ist der base64-dekodierte Teil.
 * Herkunft:  Spezifikation Standard Webhooks (github.com/standard-webhooks/standard-webhooks, Apache-2.0),
 *            Toleranz 5 min wie deren JS-Bibliothek `standardwebhooks` (MIT, Svix). Eigener Code ohne Abhängigkeit.
 *            Passt zu backend/zahlung/webhook-handler-duplikat-und-reihenfolge-tolerant (Duplikate, Reihenfolge).
 * Braucht:   Node 22 (node:crypto). Im Framework den rohen Body bereitstellen (Nest: rawBody: true, Express:
 *            express.raw({ type: 'application/json' }) nur auf der Webhook-Route).
 * Starten:   node webhooks-signieren-und-pruefen.ts
 * Geprüft:   ja, am 2026-12-03 mit `node webhooks-signieren-und-pruefen.ts` (Node 22.23): gültig, zu alt, aus der
 *            Zukunft, veränderter Body, falscher Schlüssel, Schlüsselwechsel mit zwei Signaturen, kaputte Einträge.
 *            Gegenprobe in beide Richtungen mit `standardwebhooks` 1.0.0 (npm, MIT): deren Signatur prüft hier,
 *            unsere prüft dort. Und `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler
 *            --types node`.
 */
import assert from 'node:assert/strict';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const TOLERANCE_S = 5 * 60;

export const newSecret = () => `whsec_${randomBytes(32).toString('base64')}`;
const keyOf = (secret: string) => Buffer.from(secret.replace(/^whsec_/, ''), 'base64');

const hmac = (secret: string, id: string, ts: number, body: string) =>
  createHmac('sha256', keyOf(secret)).update(`${id}.${ts}.${body}`).digest('base64');

/** Header für einen Versand. Mehrere Schlüssel = mehrere Signaturen (beim Schlüsselwechsel). */
export function sign(secrets: string[], id: string, body: string, now = Math.floor(Date.now() / 1000)) {
  return {
    'webhook-id': id,
    'webhook-timestamp': String(now),
    'webhook-signature': secrets.map((s) => `v1,${hmac(s, id, now, body)}`).join(' '),
  };
}

export class WebhookError extends Error {}

/** Prüft rohen Body + Header gegen alle gültigen Schlüssel. Gibt die webhook-id zurück oder wirft WebhookError. */
export function verify(secrets: string[], rawBody: string, headers: Record<string, string | undefined>,
  now = Math.floor(Date.now() / 1000)): string {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const id = h['webhook-id'];
  const tsRaw = h['webhook-timestamp'];
  const sigs = h['webhook-signature'];
  if (!id || !tsRaw || !sigs) throw new WebhookError('Header fehlen');
  const ts = Number(tsRaw);
  if (!Number.isInteger(ts)) throw new WebhookError('Zeitstempel ungültig');
  if (now - ts > TOLERANCE_S) throw new WebhookError('zu alt');
  if (ts - now > TOLERANCE_S) throw new WebhookError('aus der Zukunft');
  for (const secret of secrets) {
    const want = Buffer.from(hmac(secret, id, ts, rawBody));
    for (const entry of sigs.split(' ')) {
      const [version, sig] = entry.split(',', 2);
      if (version !== 'v1' || !sig) continue; // unbekannte Versionen und kaputte Einträge überspringen
      const got = Buffer.from(sig);
      if (got.length === want.length && timingSafeEqual(got, want)) return id;
    }
  }
  throw new WebhookError('keine gültige Signatur');
}

// --- Demo ---
const oldKey = newSecret();
const newKey = newSecret();
const body = JSON.stringify({ type: 'order.paid', data: { id: 'o_123', total: 4200 } });
const now = Math.floor(Date.now() / 1000);

const hdr = sign([oldKey], 'msg_1', body, now);
assert.equal(verify([oldKey], body, hdr, now), 'msg_1');
// Großschreibung der Header egal
assert.equal(verify([oldKey], body, { 'Webhook-Id': hdr['webhook-id'], 'Webhook-Timestamp': hdr['webhook-timestamp'], 'Webhook-Signature': hdr['webhook-signature'] }, now), 'msg_1');
assert.throws(() => verify([oldKey], body, hdr, now + TOLERANCE_S + 1), /zu alt/);
assert.throws(() => verify([oldKey], body, sign([oldKey], 'msg_1', body, now + TOLERANCE_S + 60), now), /Zukunft/);
// ein Leerzeichen mehr (neu serialisiertes JSON) bricht die Signatur
assert.throws(() => verify([oldKey], JSON.stringify(JSON.parse(body), null, 1), hdr, now), /keine gültige/);
assert.throws(() => verify([newKey], body, hdr, now), /keine gültige/);
// Schlüsselwechsel: Sender signiert mit beiden, Empfänger kennt erst den alten, dann nur noch den neuen
const both = sign([oldKey, newKey], 'msg_2', body, now);
assert.equal(verify([oldKey], body, both, now), 'msg_2');
assert.equal(verify([newKey], body, both, now), 'msg_2');
// kaputte und fremde Einträge davor stören nicht
assert.equal(verify([oldKey], body, { ...hdr, 'webhook-signature': `v1, v2,abc v1,!!! ${hdr['webhook-signature']}` }, now), 'msg_1');
assert.throws(() => verify([oldKey], body, { ...hdr, 'webhook-signature': undefined }, now), /Header fehlen/);

// Gegenprobe mit der Referenz-Bibliothek, nur wenn installiert (npm i standardwebhooks)
try {
  const { Webhook } = await import('standardwebhooks' as string) as { Webhook: new (s: string) => { sign(id: string, d: Date, p: string): string; verify(p: string, h: Record<string, string>): unknown } };
  const ref = new Webhook(oldKey.replace(/^whsec_/, ''));
  const refSig = ref.sign('msg_3', new Date(now * 1000), body);
  assert.equal(verify([oldKey], body, { 'webhook-id': 'msg_3', 'webhook-timestamp': String(now), 'webhook-signature': refSig }, now), 'msg_3');
  ref.verify(body, sign([oldKey], 'msg_4', body));
  console.log('Gegenprobe mit standardwebhooks: ok');
} catch (e) {
  if ((e as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND') throw e;
}
console.log('ok: gültig, Zeitfenster, roher Body, falscher Schlüssel, Schlüsselwechsel, kaputte Einträge');
