/*
 * Test-Nähte per Parameter: Default = echt, Test reicht Fake herein
 *
 * Wozu:      Funktionen mit Seiteneffekten (Netz, DNS, Browser, Uhr, Umgebungsvariablen) sind ohne
 *            Hilfsmittel nur mit dem echten Internet testbar. Statt eines Mocking-Frameworks, das
 *            Importe umbiegt, nimmt die Funktion ihren Seiteneffekt als optionalen Parameter mit dem
 *            echten Wert als Default. Produktivcode ruft sie wie immer auf, der Test reicht ein Fake herein.
 * Ablauf:    Fünf Formen derselben Idee, von klein nach groß:
 *            1. Einzelne Funktion als Parameter:   `checkOnline(job, fetcher = fetchPage)`
 *            2. Schmales Interface statt Bibliothek: `DnsLookup` nennt nur die benutzten Methoden.
 *            3. `deps`-Objekt bei mehreren Seiteneffekten, mit Defaults zusammengeführt.
 *            4. Lazy-Fabrik für Teures (Browser): der Default wird erst gebaut, wenn er wirklich gebraucht wird.
 *            5. Uhr und Umgebung: `now = () => new Date()`, `env` als Objekt statt `process.env` im Code.
 * Herkunft:  eigenes Projekt (privat): lib/offline-check.ts (PageFetcher), lib/mail-check.ts (DnsLookup, Abschnitt
 *            pruefeDomain), lib/gmail-sync.ts (GmailSyncDeps, defaultDeps), lib/anschreiben-runner.ts
 *            (EmailFinder), lib/chat/session.ts (now), lib/duplicates.ts (MergeBriefOps, now);
 *            eigenes Projekt (privat): llm/factory.ts (FactoryUmgebung)
 * Braucht:   nichts außer Node (geprüft mit Node 22). Die Tests gehen nicht ins Netz.
 * Starten:   node --test injizierbare-abhaengigkeiten-als-test-naht.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test injizierbare-abhaengigkeiten-als-test-naht.ts` und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Eine Naht nur dort, wo es wirklich zwei Adapter gibt (echt + Fake). Jede weitere ist nur Umweg.
 * - Den Typ der Naht eng halten: nur die Methoden, die die Funktion benutzt. Dann ist das Fake drei
 *   Zeilen lang, und man sieht am Typ, was die Funktion von der Außenwelt will.
 * - Der Default darf beim Laden der Datei nichts Teures starten. `dns = defaultDns()` als
 *   Parameter-Default wird erst beim Aufruf ausgewertet, und nur, wenn nichts übergeben wurde.
 * - Beim `deps`-Objekt die Defaults einmischen (`{ ...defaultDeps, ...deps }`). Im Original ersetzt
 *   ein übergebenes Objekt die Defaults ganz; ein Test, der nur einen Eintrag austauschen will, muss
 *   dann alle angeben.
 * - Wer eine Ressource selbst erzeugt, schließt sie auch. Eine hereingereichte gehört dem Aufrufer.
 */
import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { test } from 'node:test';

// ── 1. Einzelne Funktion als Parameter ──────────────────────────────────────

interface PageResult { ok: boolean; status: number; finalUrl: string }
type PageFetcher = (url: string) => Promise<PageResult>;

/** Der echte Adapter. Fehler werden zu status 0, damit der Aufrufer nur ein Ergebnis-Format kennt. */
const fetchPage: PageFetcher = async (url) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return { ok: response.ok, status: response.status, finalUrl: response.url };
  } catch {
    return { ok: false, status: 0, finalUrl: url };
  }
};

type OnlineVerdict = 'offline' | 'online' | 'unknown';

// Drei Werte statt boolean: "konnte es nicht feststellen" darf nie wie "ist weg" behandelt werden.
async function checkOnline(url: string, fetcher: PageFetcher = fetchPage): Promise<OnlineVerdict> {
  const result = await fetcher(url);
  if (result.status === 404 || result.status === 410) return 'offline';
  if (!result.ok) return 'unknown'; // 429, 5xx, Timeout sagen etwas über die Verbindung, nicht über die Seite
  return 'online';
}

// ── 2. Schmales Interface statt der ganzen Bibliothek ───────────────────────

interface DnsLookup {
  resolveMx(domain: string): Promise<{ exchange: string }[]>;
  resolve4(domain: string): Promise<string[]>;
}

function defaultDns(): DnsLookup {
  return new Resolver({ timeout: 5000, tries: 2 }); // erfüllt DnsLookup strukturell, ohne `implements`
}

type DomainVerdict = 'ok' | 'dead' | 'unclear';
const errorCode = (error: unknown) => (error as { code?: string })?.code ?? '';

async function checkMailDomain(domain: string, dns: DnsLookup = defaultDns()): Promise<DomainVerdict> {
  try {
    if ((await dns.resolveMx(domain)).length > 0) return 'ok';
  } catch (error) {
    if (errorCode(error) === 'ENOTFOUND') return 'dead';
    if (errorCode(error) !== 'ENODATA') return 'unclear'; // DNS selbst nicht erreichbar
  }
  try {
    return (await dns.resolve4(domain)).length > 0 ? 'ok' : 'dead'; // ohne MX gilt der A-Eintrag
  } catch (error) {
    return errorCode(error) === 'ENODATA' || errorCode(error) === 'ENOTFOUND' ? 'dead' : 'unclear';
  }
}

// ── 3. deps-Objekt + 4. Lazy-Fabrik + 5. Uhr ────────────────────────────────

interface AddressFinder {
  find(company: string): Promise<string | null>;
  close(): Promise<void>;
}

/** Steht für etwas Teures (im Original: Chromium starten). Zählt mit, damit die Demo es prüfen kann. */
let browsersStarted = 0;
async function createBrowserFinder(): Promise<AddressFinder> {
  browsersStarted++;
  return { find: async () => null, close: async () => {} };
}

interface OutreachDeps {
  checkDomain: (domain: string) => Promise<DomainVerdict>;
  /** Fabrik, nicht das fertige Objekt: gebaut wird erst beim ersten Bedarf. */
  createFinder: () => Promise<AddressFinder>;
  now: () => Date;
  warn: (message: string) => void;
}

const defaultDeps: OutreachDeps = {
  checkDomain: (domain) => checkMailDomain(domain),
  createFinder: createBrowserFinder,
  now: () => new Date(),
  warn: (message) => console.warn(message),
};

interface Company { name: string; email?: string }
interface Contact { name: string; email: string; checkedAt: string }

async function collectContacts(companies: Company[], deps: Partial<OutreachDeps> = {}): Promise<Contact[]> {
  const { checkDomain, createFinder, now, warn } = { ...defaultDeps, ...deps };
  let finder: AddressFinder | undefined;
  const contacts: Contact[] = [];
  try {
    for (const company of companies) {
      // Haben alle Firmen schon eine Adresse, wird der Browser nie gestartet.
      const email = company.email ?? await (finder ??= await createFinder()).find(company.name);
      if (!email) { warn(`${company.name}: keine Adresse gefunden`); continue; }
      const verdict = await checkDomain(email.split('@')[1] ?? '');
      if (verdict === 'dead') { warn(`${company.name}: Domain nimmt keine Mail an`); continue; }
      contacts.push({ name: company.name, email, checkedAt: now().toISOString() });
    }
  } finally {
    await finder?.close(); // selbst erzeugt → selbst schließen, auch bei Fehlern
  }
  return contacts;
}

// ── 5b. Umgebung als Objekt ─────────────────────────────────────────────────

/** `env` ist ein schlichtes Objekt. Der Aufrufer ganz außen übergibt `process.env`, der Test ein Literal. */
function apiKeyFor(provider: string, env: Record<string, string | undefined>): string {
  const variable = `${provider.toUpperCase()}_API_KEY`;
  const value = env[variable]?.trim();
  // Konfigurationsfehler kann der Benutzer beheben: die Meldung nennt Variable und Datei.
  if (!value) throw new Error(`Für "${provider}" fehlt ${variable} in .env (Vorlage: .env.example)`);
  return value;
}

// ── Tests: alles ohne Netz, Browser und echte Uhr ───────────────────────────

const page = (status: number): PageFetcher => async (url) => ({ ok: status >= 200 && status < 300, status, finalUrl: url });

test('1: Fetcher als Parameter', async () => {
  assert.equal(await checkOnline('http://localhost/job/1', page(200)), 'online');
  assert.equal(await checkOnline('http://localhost/job/1', page(404)), 'offline');
  assert.equal(await checkOnline('http://localhost/job/1', page(429)), 'unknown', 'Rate-Limit ist kein "weg"');
  assert.equal(await checkOnline('http://localhost/job/1', page(0)), 'unknown', 'Timeout');
});

test('2: DNS-Fake hat genau die zwei benutzten Methoden', async () => {
  const fail = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(await checkMailDomain('a.example', { resolveMx: async () => [{ exchange: 'mx.a.example' }], resolve4: fail('unused') }), 'ok');
  assert.equal(await checkMailDomain('a.example', { resolveMx: fail('ENODATA'), resolve4: async () => ['192.0.2.1'] }), 'ok');
  assert.equal(await checkMailDomain('a.example', { resolveMx: fail('ENOTFOUND'), resolve4: fail('unused') }), 'dead');
  assert.equal(await checkMailDomain('a.example', { resolveMx: fail('ETIMEOUT'), resolve4: fail('unused') }), 'unclear');
});

test('3-5: deps-Objekt, feste Uhr, Fake-Finder wird geschlossen', async () => {
  const warnings: string[] = [];
  let closed = 0;
  const contacts = await collectContacts(
    [{ name: 'Alpha', email: 'jobs@alpha.example' }, { name: 'Beta' }, { name: 'Gamma' }, { name: 'Delta', email: 'hr@dead.example' }],
    {
      checkDomain: async (domain) => (domain === 'dead.example' ? 'dead' : 'ok'),
      createFinder: async () => ({
        find: async (company) => (company === 'Beta' ? 'office@beta.example' : null),
        close: async () => { closed++; },
      }),
      now: () => new Date('2026-01-02T03:04:05Z'),
      warn: (message) => warnings.push(message),
    },
  );
  assert.deepEqual(contacts, [
    { name: 'Alpha', email: 'jobs@alpha.example', checkedAt: '2026-01-02T03:04:05.000Z' },
    { name: 'Beta', email: 'office@beta.example', checkedAt: '2026-01-02T03:04:05.000Z' },
  ]);
  assert.deepEqual(warnings, ['Gamma: keine Adresse gefunden', 'Delta: Domain nimmt keine Mail an']);
  assert.equal(closed, 1);
});

test('4: Lazy-Fabrik startet nichts, wenn alle Adressen bekannt sind; Defaults bleiben für den Rest', async () => {
  // Nur checkDomain ersetzt. createFinder ist der echte Default, wird aber nie aufgerufen.
  const contacts = await collectContacts([{ name: 'Alpha', email: 'jobs@alpha.example' }], { checkDomain: async () => 'ok' });
  assert.equal(contacts.length, 1);
  assert.equal(browsersStarted, 0);
  assert.ok(Math.abs(Date.parse(contacts[0]!.checkedAt) - Date.now()) < 5000, 'ohne Angabe gilt die echte Uhr');
});

test('5b: Umgebung als Objekt', () => {
  assert.equal(apiKeyFor('demo', { DEMO_API_KEY: ' placeholder-key ' }), 'placeholder-key');
  assert.throws(() => apiKeyFor('demo', {}), /fehlt DEMO_API_KEY in \.env/);
});
