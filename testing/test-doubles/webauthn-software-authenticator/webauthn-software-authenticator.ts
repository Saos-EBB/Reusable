/*
 * Software-Authenticator für Passkey-Tests: ES256, Attestation none, CBOR von Hand, gegen die echte Prüfung ohne Browser
 *
 * Wozu:      Passkey-Routen (WebAuthn) lassen sich nur mit einem Gerät oder einem Browser mit virtuellem Authenticator
 *            durchspielen. Das ist langsam und braucht Chrome in der CI. Dieser Test-Double ist ein reines Node-Objekt,
 *            das Registrierungs- und Anmeldeantworten so erzeugt, wie ein echtes Gerät sie schicken würde. Der Server
 *            prüft sie mit seiner echten Bibliothek (@simplewebauthn/server), nichts wird gemockt. Ergebnis: Passkey-Tests
 *            laufen in Millisekunden in jedem `node --test`.
 * Ablauf:    1. Konstruktor: ES256-Schlüsselpaar (P-256) und eine zufällige Credential-ID wie auf einem Gerät.
 *            2. registrieren(optionen): authenticatorData = sha256(rpId) | Flags (UP, UV, AT) | signCount (4 Byte BE)
 *               | attestedCredentialData (AAGUID 16×0, Länge der ID, ID, öffentlicher Schlüssel als COSE-Key).
 *               Daraus attestationObject {fmt:"none", attStmt:{}, authData} per kleinem CBOR-Encoder. Dazu
 *               clientDataJSON {type:"webauthn.create", challenge, origin}. Antwort im JSON-Format, das
 *               @simplewebauthn/browser auch liefert (base64url).
 *            3. anmelden(optionen): signCount +1, authenticatorData ohne Schlüssel, clientDataJSON {type:"webauthn.get"},
 *               Signatur ES256 (DER) über authenticatorData || sha256(clientDataJSON).
 *            4. Schalter für Fehlerfälle: `uv = false` (Gerät ohne PIN/Fingerabdruck), anderer Origin als Parameter.
 *            Die Tests unten schicken die Antworten durch verifyRegistrationResponse und verifyAuthenticationResponse.
 * Herkunft:  Saos' eigener Code: myWebLib packages/kernel/src/konto/test-authenticator.ts (Authenticator, CBOR),
 *            passkeys.ts und konto.test.ts (Aufruf der Prüfung, Fehlerfälle). Hier um den Origin bei der Anmeldung und
 *            eine Längenprüfung im CBOR-Encoder ergänzt. Formate nach W3C WebAuthn Level 2, CBOR nach RFC 8949,
 *            COSE-Key nach RFC 8152. Nur zum Prüfen: @simplewebauthn/server 14.1.0 (MIT) als devDependency.
 *            Siehe auch backend/auth/passkeys-webauthn-simplewebauthn: dort derselbe Ablauf im Browser mit Chrome
 *            headless geprüft; dies ist die schnelle Variante für die CI.
 * Braucht:   Node 22.18 oder neuer (führt .ts ohne Flag direkt aus; ältere 22er nur mit
 *            --experimental-strip-types). Die nächste package.json braucht "type": "module", sonst bricht Node mit
 *            "Cannot use import statement outside a module" ab. Der Authenticator selbst nur node:crypto. Für die
 *            Tests `npm i -D @simplewebauthn/server@14.1.0`.
 * Starten:   npm init -y && npm pkg set type=module && npm i -D @simplewebauthn/server@14.1.0
 *            node --test webauthn-software-authenticator.ts
 * Geprüft:   ja, am 2026-12-17 mit Node 26.15 und @simplewebauthn/server 14.1.0 in einem frischen Ordner nach
 *            „Starten“: `node --test webauthn-software-authenticator.ts` → 9 Tests grün (CBOR gegen Beispiele aus RFC 8949 Anhang A,
 *            Registrierung und Anmeldung bestehen die echte Prüfung, signCount steigt 1 → 2 und kommt als newCounter
 *            zurück; manipulierte Challenge, falscher Origin, kaputte Signatur, fremdes Gerät, wiederholte alte Antwort
 *            und fehlende Nutzerprüfung werden abgelehnt). tsc 7.0 --noEmit --strict ohne Fehler. Gegenprobe: mit
 *            dsaEncoding "ieee-p1363" statt DER fallen die beiden Tests mit gültiger Anmeldung durch.
 *
 * Fallstricke:
 * - Nicht gebaut: andere Algorithmen als ES256 (-7), echte Attestation (packed, tpm, ...), Erweiterungen, Backup-Flags
 *   (BE/BS). Für Tests gegen eine Bibliothek, die "none" erlaubt, reicht das; wer Attestation prüfen will, braucht
 *   echte Geräte oder den virtuellen Authenticator im Browser.
 * - Der COSE-Key braucht Zahlen als Schlüssel (1, 3, -1, -2, -3). Darum eine Map, kein Objekt: Object.entries machte
 *   aus 1 den Text "1", und die Bibliothek fände den Schlüssel nicht.
 * - Die Signatur muss DER-kodiert sein (WebAuthn verlangt das für ES256). node:crypto sign() liefert bei EC-Schlüsseln
 *   DER als Standard; mit dsaEncoding "ieee-p1363" (r||s) schlägt die Prüfung fehl.
 * - Signiert wird authenticatorData || sha256(clientDataJSON), nicht das JSON selbst. Der Server prüft genau diese
 *   Bytes, also clientDataJSON einmal bauen und dieselben Bytes signieren und verschicken.
 * - signCount muss steigen, sobald er einmal > 0 war, sonst wirft die Bibliothek (Hinweis auf geklonten Schlüssel).
 *   Eine wiederholte alte Antwort fällt darum auch ohne Challenge-Prüfung durch. Der Server muss newCounter speichern.
 * - Der CBOR-Encoder kann nur, was hier gebraucht wird: ganze Zahlen, Text, Bytes, Maps, Längen bis 65535. Er wirft
 *   bei allem anderen, statt still falsche Bytes zu liefern.
 * - Nur für Tests. Der private Schlüssel liegt im Speicher des Prozesses, das ist kein Ersatz für ein Gerät.
 */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
// Nur für die Tests unten (devDependency); der Authenticator selbst braucht nur node:crypto.
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type WebAuthnCredential,
} from '@simplewebauthn/server';

// ── CBOR, nur das Nötige (RFC 8949) ─────────────────────────────────────────

type Cbor = number | string | Buffer | Map<number | string, Cbor> | { [k: string]: Cbor };

/** Kopf eines CBOR-Elements: 3 Bit Haupttyp, dann die Zahl bzw. Länge (direkt, 1 oder 2 Byte). */
function kopf(major: number, n: number): Buffer {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`CBOR: ${n} wird hier nicht unterstützt`);
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const b = Buffer.alloc(3);
  b[0] = (major << 5) | 25;
  b.writeUInt16BE(n, 1);
  return b;
}

export function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? kopf(0, v) : kopf(1, -1 - v); // Typ 0: positiv, Typ 1: negativ
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return Buffer.concat([kopf(3, b.length), b]); // Typ 3: Text
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([kopf(2, v.length), v]); // Typ 2: Bytes
  const eintraege = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([kopf(5, eintraege.length), ...eintraege.flatMap(([k, w]) => [cbor(k), cbor(w)])]); // Typ 5: Map
}

const b64u = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

// Flags in authenticatorData (WebAuthn §6.1)
const UP = 0x01; // Nutzer anwesend
const UV = 0x04; // Nutzer geprüft (PIN, Fingerabdruck)
const AT = 0x40; // attestedCredentialData folgt

// ── Der Authenticator ───────────────────────────────────────────────────────

export class SoftwareAuthenticator {
  readonly credentialId = randomBytes(16);
  private readonly privat: KeyObject;
  private readonly oeffentlich: KeyObject;
  /** signCount; steigt bei jeder Anmeldung. */
  zaehler = 0;
  /** false: Gerät meldet keine Nutzerprüfung (kein PIN/Fingerabdruck). */
  uv = true;

  readonly rpId: string;
  readonly origin: string;

  constructor(rpId: string, origin: string) {
    this.rpId = rpId;
    this.origin = origin;
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privat = privateKey;
    this.oeffentlich = publicKey;
  }

  /** Öffentlicher Schlüssel als COSE-Key: kty 2 (EC2), alg -7 (ES256), crv 1 (P-256), x, y. */
  private coseKey(): Buffer {
    const jwk = this.oeffentlich.export({ format: 'jwk' });
    return cbor(new Map<number, Cbor>([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')],
    ]));
  }

  private authData(mitSchluessel: boolean): Buffer {
    const flags = UP | (this.uv ? UV : 0) | (mitSchluessel ? AT : 0);
    const zahl = Buffer.alloc(4);
    zahl.writeUInt32BE(this.zaehler);
    const teile: Buffer[] = [sha256(this.rpId), Buffer.from([flags]), zahl];
    if (mitSchluessel) {
      const laenge = Buffer.alloc(2);
      laenge.writeUInt16BE(this.credentialId.length);
      teile.push(Buffer.alloc(16) /* AAGUID: keine Angabe */, laenge, this.credentialId, this.coseKey());
    }
    return Buffer.concat(teile);
  }

  private clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  /** Antwort auf navigator.credentials.create(); `optionen` = Ausgabe von generateRegistrationOptions. */
  registrieren(optionen: { challenge: string }, origin = this.origin) {
    const attestation = cbor({ fmt: 'none', attStmt: {}, authData: this.authData(true) });
    return {
      id: b64u(this.credentialId), rawId: b64u(this.credentialId), type: 'public-key' as const, clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(this.clientData('webauthn.create', optionen.challenge, origin)),
        attestationObject: b64u(attestation),
        transports: ['internal' as const],
      },
    };
  }

  /** Antwort auf navigator.credentials.get(); `optionen` = Ausgabe von generateAuthenticationOptions. */
  anmelden(optionen: { challenge: string }, origin = this.origin) {
    this.zaehler++;
    const ad = this.authData(false);
    const cd = this.clientData('webauthn.get', optionen.challenge, origin);
    const signatur = sign('sha256', Buffer.concat([ad, sha256(cd)]), this.privat); // DER, wie WebAuthn es will
    return {
      id: b64u(this.credentialId), rawId: b64u(this.credentialId), type: 'public-key' as const, clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(signatur) },
    };
  }
}

// ── Tests gegen die echte Prüfung ───────────────────────────────────────────


const RP_ID = 'beispiel.test';
const ORIGIN = 'https://beispiel.test';

const registrierOptionen = () => generateRegistrationOptions({
  rpName: 'Beispiel', rpID: RP_ID, userName: 'demo@beispiel.test', attestationType: 'none',
  authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
});
const anmeldeOptionen = () => generateAuthenticationOptions({ rpID: RP_ID, userVerification: 'required' });

const pruefeRegistrierung = (response: ReturnType<SoftwareAuthenticator['registrieren']>, expectedChallenge: string) =>
  verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID, requireUserVerification: true });

const pruefeAnmeldung = (response: ReturnType<SoftwareAuthenticator['anmelden']>, expectedChallenge: string, credential: WebAuthnCredential) =>
  verifyAuthenticationResponse({ response, expectedChallenge, expectedOrigin: ORIGIN, expectedRPID: RP_ID, credential, requireUserVerification: true });

/** Registriert ein Gerät und gibt zurück, was der Server speichern würde. */
async function registriert(geraet: SoftwareAuthenticator): Promise<WebAuthnCredential> {
  const o = await registrierOptionen();
  const v = await pruefeRegistrierung(geraet.registrieren(o), o.challenge);
  assert.ok(v.verified && v.registrationInfo);
  return v.registrationInfo.credential;
}

test('CBOR stimmt mit Beispielen aus RFC 8949 Anhang A überein', () => {
  const faelle: [Cbor, string][] = [
    [0, '00'], [23, '17'], [24, '1818'], [100, '1864'], [1000, '1903e8'],
    [-1, '20'], [-10, '29'], [-100, '3863'], ['a', '6161'], ['IETF', '6449455446'],
    [Buffer.from('01020304', 'hex'), '4401020304'],
    [new Map<number, Cbor>([[1, 2], [3, 4]]), 'a201020304'],
    [{ a: 1, b: 'c' }, 'a261610161626163'],
  ];
  for (const [wert, hex] of faelle) assert.equal(cbor(wert).toString('hex'), hex);
  assert.throws(() => cbor(70000), RangeError);
  assert.throws(() => cbor(1.5), RangeError);
});

test('Registrierung besteht verifyRegistrationResponse; gespeichert wird ID und ES256-Schlüssel', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const o = await registrierOptionen();
  const v = await pruefeRegistrierung(geraet.registrieren(o), o.challenge);
  assert.equal(v.verified, true);
  assert.ok(v.registrationInfo);
  assert.equal(v.registrationInfo.credential.id, geraet.credentialId.toString('base64url'));
  assert.equal(v.registrationInfo.fmt, 'none');
  assert.equal(v.registrationInfo.userVerified, true);
  assert.equal(v.registrationInfo.credential.counter, 0);
});

test('Anmeldung besteht verifyAuthenticationResponse; signCount steigt und kommt als newCounter zurück', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const credential = await registriert(geraet);
  for (const erwartet of [1, 2]) {
    const o = await anmeldeOptionen();
    const v = await pruefeAnmeldung(geraet.anmelden(o), o.challenge, credential);
    assert.equal(v.verified, true);
    assert.equal(v.authenticationInfo.newCounter, erwartet);
    assert.equal(v.authenticationInfo.userVerified, true);
    credential.counter = v.authenticationInfo.newCounter; // was der Server speichern muss
  }
});

test('manipulierte Challenge wird abgelehnt (Registrierung und Anmeldung)', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const o = await registrierOptionen();
  await assert.rejects(pruefeRegistrierung(geraet.registrieren({ challenge: 'gefaelscht' }), o.challenge), /challenge/i);
  const credential = await registriert(geraet);
  const a = await anmeldeOptionen();
  await assert.rejects(pruefeAnmeldung(geraet.anmelden({ challenge: 'gefaelscht' }), a.challenge, credential), /challenge/i);
});

test('falscher Origin wird abgelehnt (nachgebaute Seite)', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const o = await registrierOptionen();
  await assert.rejects(pruefeRegistrierung(geraet.registrieren(o, 'https://boese.test'), o.challenge), /origin/i);
  const credential = await registriert(geraet);
  const a = await anmeldeOptionen();
  await assert.rejects(pruefeAnmeldung(geraet.anmelden(a, 'https://boese.test'), a.challenge, credential), /origin/i);
});

test('kaputte Signatur und fremdes Gerät werden abgelehnt', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const credential = await registriert(geraet);
  const o = await anmeldeOptionen();
  const antwort = geraet.anmelden(o);
  const sig = Buffer.from(antwort.response.signature, 'base64url');
  sig[sig.length - 1] ^= 0x01;
  const kaputt = { ...antwort, response: { ...antwort.response, signature: b64u(sig) } };
  const v = await pruefeAnmeldung(kaputt, o.challenge, credential).catch(() => ({ verified: false }));
  assert.equal(v.verified, false);

  // Anderes Gerät, gleiche Credential-ID vorgetäuscht: Signatur passt nicht zum gespeicherten Schlüssel.
  const fremd = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const o2 = await anmeldeOptionen();
  const f = await pruefeAnmeldung({ ...fremd.anmelden(o2), id: credential.id, rawId: credential.id }, o2.challenge, credential)
    .catch(() => ({ verified: false }));
  assert.equal(f.verified, false);
});

test('alte Antwort erneut geschickt: signCount steigt nicht → abgelehnt', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const credential = await registriert(geraet);
  const o = await anmeldeOptionen();
  const antwort = geraet.anmelden(o);
  const v = await pruefeAnmeldung(antwort, o.challenge, credential);
  credential.counter = v.authenticationInfo.newCounter;
  // Selbst wenn der Server die Challenge vergessen hätte zu löschen: der Zähler fängt die Wiederholung.
  await assert.rejects(pruefeAnmeldung(antwort, o.challenge, credential), /counter/i);
});

test('Gerät ohne Nutzerprüfung (uv=false) wird bei userVerification "required" abgelehnt', async () => {
  const geraet = new SoftwareAuthenticator(RP_ID, ORIGIN);
  const credential = await registriert(geraet);
  geraet.uv = false;
  const o = await anmeldeOptionen();
  await assert.rejects(pruefeAnmeldung(geraet.anmelden(o), o.challenge, credential), /verif/i);
  const r = await registrierOptionen();
  await assert.rejects(pruefeRegistrierung(geraet.registrieren(r), r.challenge), /verif/i);
});

test('anderer rpId (Passkey einer anderen Domain) wird abgelehnt', async () => {
  const geraet = new SoftwareAuthenticator('andere.test', ORIGIN);
  const o = await registrierOptionen();
  await assert.rejects(pruefeRegistrierung(geraet.registrieren(o), o.challenge), /rp ?id/i);
});
