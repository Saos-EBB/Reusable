/*
 * Firmenverzeichnis per Playwright durchsuchen (Cookie-Banner, Formular, Treffer abgleichen)
 *
 * Wozu:      Zu einem Firmennamen wird die Kontaktadresse gesucht. Zuerst gratis per Regex im vorhandenen
 *            Text; nur wenn dort nichts steht, über die Suche eines Verzeichnisses. Diese Suche
 *            funktioniert nur über das echte Formular, also bedient ein Browser die Seite wie ein Mensch.
 * Ablauf:    1. extractFromDescription: Adresse im Text suchen, vorher "(at)" und "[dot]" zurückübersetzen.
 *            2. Sonst: Startseite laden, Cookie-Banner wegklicken (falls da).
 *            3. Suchfeld füllen, Enter, auf den Text "N Treffer" warten.
 *            4. Kandidatenlinks einsammeln, Dubletten entfernen, deckeln.
 *            5. Über den normalisierten Firmennamen den passenden Treffer wählen.
 *            6. Detailseite laden, kurz auf einen mailto:-Link warten, Adresse zurückgeben.
 * Herkunft:  eigenes Projekt (privat): lib/find-email.ts, lib/anschreiben-runner.ts (EmailFinder-Seam)
 * Braucht:   playwright 1.x mit Chromium (npm i playwright && npx playwright install chromium); geprüft mit 1.63
 * Starten:   node browser-suche-per-formular.ts
 *            (die Demo startet ein kleines Verzeichnis auf localhost und sucht nur dort)
 * Geprüft:   ja, am 2026-11-15 mit node browser-suche-per-formular.ts (Node 22.23, playwright 1.63, Chromium headless)
 *            und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Eine von Hand gebaute Such-URL (?q=…) lieferte im Original 0 Treffer, weil der Server-Sitzung der
 *   Zustand fehlte, den erst der Besuch der Startseite anlegt. Darum echte Formular-Interaktion. Die
 *   Demo bildet das nach (Sitzungs-Cookie).
 * - null heißt "gesucht, nichts gefunden". Scheitert die Suche selbst (Timeout, Seite umgebaut, Sperre),
 *   wird geworfen. Wer beides zu null macht, merkt sich "Firma hat keine Adresse" und sucht nie wieder.
 * - Der Zähltext ("0 Treffer") steht auch bei null Treffern da. Darauf warten, nicht auf Ergebnislinks.
 * - Kurze, getrennte Timeouts je Schritt. Viele Einträge haben keinen mailto:-Link; dort nur kurz warten.
 * - Ein Browser für den ganzen Stapel, nicht einer pro Firma. Der Finder ist ein Interface mit
 *   find()/close(), damit Tests eine Attrappe ohne Browser einsetzen können.
 * - Mehrere Fehlschläge in Folge heißen meist: gesperrt oder Seite weg. Dann sofort aufhören, statt für
 *   jede weitere Firma die Timeouts abzusitzen (withFailureBrake).
 * - Das Original übersetzte auch ein alleinstehendes " at " in "@". Das erfindet Adressen aus normalem
 *   Text ("look at example.com"). Hier werden nur geklammerte Formen übersetzt.
 * - Nur für eigene, sparsame Werkzeuge: eine Suche pro Firma, Pause dazwischen, Nutzungsbedingungen
 *   und robots.txt des Verzeichnisses beachten.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Page } from 'playwright';

// --- Stufe 1: gratis aus dem Text --------------------------------------------------------------

const OBFUSCATIONS: Array<[RegExp, string]> = [
  [/\s*[([]\s*at\s*[)\]]\s*/gi, '@'],
  [/\s*[([]\s*dot\s*[)\]]\s*/gi, '.'],
];
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

export function extractFromDescription(description: string): string | null {
  let text = description;
  for (const [pattern, replacement] of OBFUSCATIONS) text = text.replace(pattern, replacement);
  return text.match(EMAIL_RE)?.[0] ?? null;
}

// --- Namensabgleich ---------------------------------------------------------------------------

// Rechtsformen und Sonderzeichen weg. Mehr braucht es nicht, um "Acme GmbH" von
// "Acme Handels Ges.m.b.H." unterscheiden bzw. zusammenführen zu können.
const LEGAL_FORM_RE = /\b(gmbh|ag|kg|e\.?u\.?|co|group|holding)\b/g;

export function normalize(name: string): string {
  return name.toLowerCase()
    .replace(/ges\.?\s*m\.?\s*b\.?\s*h\.?/g, 'gmbh')
    .replace(LEGAL_FORM_RE, '')
    .replace(/[^a-z0-9]/g, '');
}

export function isMatch(wanted: string, candidate: string): boolean {
  const a = normalize(wanted), b = normalize(candidate);
  if (!a || !b) return false; // leerer Name würde sonst auf alles passen
  return a.includes(b) || b.includes(a);
}

// --- Stufe 2: Suche über das Formular ----------------------------------------------------------

const LOAD_MS = 10_000;
const WAIT_MS = 5_000;
const MAIL_LINK_MS = 1_000;
const MAX_CANDIDATES = 15;
const DETAIL_LINK_RE = /\/company\/[a-z0-9-]+_[A-Za-z0-9]+$/;

// null = gesucht, nichts gefunden. Wirft, wenn die Suche selbst nicht geklappt hat.
export async function findViaDirectory(page: Page, baseUrl: string, company: string): Promise<string | null> {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: LOAD_MS });

  // Banner ist nicht immer da (zweiter Besuch): nur klicken, wenn sichtbar, Fehler dabei ignorieren.
  const necessaryOnly = page.locator('#cookie-necessary');
  if (await necessaryOnly.first().isVisible().catch(() => false)) {
    await necessaryOnly.first().click().catch(() => {});
  }

  await page.fill('#search-field', company, { timeout: WAIT_MS });
  await page.locator('#search-field').press('Enter', { timeout: WAIT_MS });
  await page.waitForFunction(() => /\d+ Treffer/.test(document.body.innerText), undefined, { timeout: WAIT_MS });

  // Regex als String übergeben: in den Browser wandern nur serialisierbare Werte.
  const candidates = await page.locator('a').evaluateAll(
    (anchors, re) => anchors
      .filter((a) => new RegExp(re).test((a as HTMLAnchorElement).href))
      .map((a) => ({ href: (a as HTMLAnchorElement).href, text: a.textContent?.trim() ?? '' })),
    DETAIL_LINK_RE.source);

  const seen = new Set<string>();
  const unique = candidates.filter((c) => !seen.has(c.href) && seen.add(c.href)).slice(0, MAX_CANDIDATES);
  const match = unique.find((c) => isMatch(company, c.text));
  if (!match) return null;

  await page.goto(match.href, { waitUntil: 'domcontentloaded', timeout: LOAD_MS });
  const mailLink = page.locator('a[href^="mailto:"]');
  await mailLink.first().waitFor({ state: 'attached', timeout: MAIL_LINK_MS }).catch(() => {});
  const addresses = await mailLink.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href.replace('mailto:', '')));
  return addresses[0] ?? null;
}

// --- Seam: der Aufrufer kennt nur dieses Interface --------------------------------------------

export interface CompanyRef { company: string; description: string }

export interface EmailFinder {
  find(ref: CompanyRef): Promise<string | null>;
  close(): Promise<void>;
}

// Nach `max` Fehlschlägen in Folge schlägt jeder weitere Aufruf sofort fehl.
export function withFailureBrake<A, R>(fn: (arg: A) => Promise<R>, max = 3): (arg: A) => Promise<R> {
  let failures = 0;
  return async (arg) => {
    if (failures >= max) throw new Error(`Suche ausgesetzt nach ${max} Fehlschlägen in Folge`);
    try {
      const result = await fn(arg);
      failures = 0;
      return result;
    } catch (err) {
      failures++;
      throw err;
    }
  };
}

export async function createBrowserEmailFinder(baseUrl: string): Promise<EmailFinder> {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage(); // eine Seite für alle Suchen
  return {
    find: withFailureBrake(async (ref: CompanyRef) =>
      extractFromDescription(ref.description) ?? await findViaDirectory(page, baseUrl, ref.company)),
    close: () => browser.close(),
  };
}

// --- Demo: kleines Verzeichnis auf localhost --------------------------------------------------

const COMPANIES = [
  { slug: 'acme-handels_A1', name: 'Acme Handels Ges.m.b.H.', mail: 'office@acme.example.com' },
  { slug: 'acme-reisen_A2', name: 'Acme Reisen KG', mail: 'reisen@acme.example.com' },
  { slug: 'nordlicht_N1', name: 'Nordlicht GmbH', mail: null }, // Eintrag ohne Adresse
];
const html = (body: string) => `<!doctype html><html lang="de"><meta charset="utf-8"><body>${body}</body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const hasSession = /sid=1/.test(req.headers.cookie ?? '');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (url.pathname === '/') {
    // Die Sitzung entsteht erst hier. Der Banner erscheint nur beim ersten Besuch.
    res.setHeader('Set-Cookie', 'sid=1; Path=/');
    res.end(html(`${hasSession ? '' : `<div id="banner" style="position:fixed;inset:0;background:#fffd">
        <button id="cookie-necessary" onclick="document.getElementById('banner').remove()">Nur notwendige</button></div>`}
      <form action="/search"><input id="search-field" name="q"></form>`));
  } else if (url.pathname === '/search') {
    const q = normalize(url.searchParams.get('q') ?? '');
    const hits = hasSession && q ? COMPANIES.filter((c) => normalize(c.name).includes(q) || q.includes(normalize(c.name))) : [];
    res.end(html(`<p>${hits.length} Treffer bei der Suche</p>
      ${hits.map((c) => `<a href="/company/${c.slug}">${c.name}</a> <a href="/company/${c.slug}">Details</a>`).join('')}
      <a href="/about">Über uns</a>`));
  } else if (url.pathname.startsWith('/company/')) {
    const c = COMPANIES.find((x) => url.pathname.endsWith(x.slug));
    res.end(html(`<h1>${c?.name}</h1>${c?.mail ? `<a href="mailto:${c.mail}">E-Mail</a>` : ''}`));
  } else {
    res.statusCode = 404;
    res.end(html('nicht gefunden'));
  }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

// Reine Funktionen
assert.equal(extractFromDescription('Bewerbung an jobs (at) acme [dot] example [dot] com senden'), 'jobs@acme.example.com');
assert.equal(extractFromDescription('Schau dir at example.com unsere Seite an'), null, 'kein erfundenes @');
assert.equal(isMatch('ACME Handels GmbH', 'Acme Handels Ges.m.b.H.'), true);
assert.equal(isMatch('Acme Handels GmbH', 'Nordlicht GmbH'), false);
assert.equal(isMatch('GmbH', 'Nordlicht GmbH'), false, 'nur Rechtsform bleibt leer und passt auf nichts');

// Die Falle: Such-URL ohne vorherigen Besuch der Startseite liefert 0 Treffer.
assert.match(await (await fetch(`${baseUrl}search?q=acme`)).text(), /0 Treffer/);

const finder = await createBrowserEmailFinder(baseUrl);
try {
  assert.equal(await finder.find({ company: 'x', description: 'Mail: hr(at)firma.example.com' }), 'hr@firma.example.com',
    'Adresse aus dem Text, ohne Browser');
  assert.equal(await finder.find({ company: 'Acme Handels GmbH', description: '' }), 'office@acme.example.com',
    'Banner weggeklickt, Formular benutzt, richtiger von zwei Acme-Treffern');
  assert.equal(await finder.find({ company: 'Nordlicht GmbH', description: '' }), null, 'Eintrag ohne Adresse (zweiter Besuch, kein Banner)');
  assert.equal(await finder.find({ company: 'Gibtesnicht AG', description: '' }), null, 'kein Treffer ist null, kein Fehler');
} finally {
  await finder.close();
}

// Verzeichnis nicht erreichbar: das ist ein Fehler, kein "nichts gefunden". Nach 3 Fehlern Schluss.
server.close();
server.closeAllConnections();
const offline = await createBrowserEmailFinder(baseUrl);
try {
  for (let i = 0; i < 3; i++) await assert.rejects(() => offline.find({ company: 'Acme', description: '' }));
  await assert.rejects(() => offline.find({ company: 'Acme', description: '' }), /Suche ausgesetzt/);
} finally {
  await offline.close();
}

// Attrappe für Tests des Aufrufers: gleiche Form, kein Browser.
const fake: EmailFinder = { find: async (ref) => (ref.company === 'Acme' ? 'office@acme.example.com' : null), close: async () => {} };
assert.equal(await fake.find({ company: 'Acme', description: '' }), 'office@acme.example.com');

console.log('ok: Text zuerst, dann Formular-Suche im Browser; null und Fehler bleiben getrennt');
