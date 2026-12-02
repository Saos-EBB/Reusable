// Smoke-Test gegen einen laufenden Stack, Browser-Variante: jede Route in Chromium laden und Fehler einsammeln
//
// Wozu:      Ein 200 vom Server heißt nicht, dass die Seite läuft: ein Skript wirft beim Start, ein Bild fehlt (404),
//            die CSP blockt den eigenen Code. Das sieht nur ein echter Browser. Dieses Skript lädt jede Route,
//            scrollt einmal (Lazy-Loading, Scroll-Szenen) und meldet alles, was dabei kaputtgeht.
// Ablauf:    1. Pro Route eine frische Seite; gesammelt werden console.error, pageerror (ungefangene Ausnahmen),
//               Antworten ≥ 400 und abgebrochene Requests, nur vom EIGENEN Origin (fremde Tracker zählen nicht).
//            2. --headers: Antwort-Header der Seite prüfen. Eine CSP darf auch nur als Report-Only kommen (Einführung
//               einer neuen Richtlinie); Einbettschutz per X-Frame-Options ODER frame-ancestors.
//            3. --ignore-api: /api/*-Fehler ignorieren (reine Vite-Vorschau ohne Backend).
//            4. Laden, kurz warten, scrollen, nochmal warten. Exit 1, wenn eine Route Fehler hat.
// Herkunft:  myWebLib: webLab/smoke/smoke.mjs
// Braucht:   Node 18+, playwright mit Chromium (npm i -D playwright && npx playwright install chromium).
// Starten:   node smoke-test-gegen-laufenden-stack.browser.mjs http://localhost:4173 --headers / /impressum "/seite#teil"
// Geprüft:   ja, am 2026-12-02 mit Node 22.23 und playwright (Chromium) gegen einen kleinen Node-Server: saubere
//            Seite OK, Seite mit werfendem Skript und fehlendem Bild FAIL, fehlende Header unter --headers gemeldet.

import { chromium } from "playwright";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [base, ...routes] = args.filter((a) => !a.startsWith("--"));
if (!base || !routes.length) {
  console.error("Aufruf: node smoke-test-gegen-laufenden-stack.browser.mjs <basis-url> [--headers] [--ignore-api] <route> …");
  process.exit(2);
}
const checkHeaders = flags.has("--headers");
const ignoreApi = flags.has("--ignore-api");
const origin = new URL(base).origin;

const browser = await chromium.launch();
let bad = 0;
for (const r of routes) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  const fails = [];
  const own = (url) => {
    const u = new URL(url);
    return u.origin === origin && !(ignoreApi && u.pathname.startsWith("/api/")) ? u : null;
  };
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
  page.on("response", (res) => {
    const u = own(res.url());
    if (u && res.status() >= 400) fails.push(res.status() + " " + u.pathname);
  });
  page.on("requestfailed", (q) => {
    const u = own(q.url());
    if (u) fails.push("failed " + u.pathname);
  });
  let status = "?";
  try {
    const resp = await page.goto(base + r, { waitUntil: "load", timeout: 30000 });
    status = resp?.status();
    if (checkHeaders && resp) {
      const h = resp.headers(); // Playwright liefert die Namen klein geschrieben
      const csp = h["content-security-policy"] ?? h["content-security-policy-report-only"] ?? "";
      if (!csp) errs.push("header: keine Content-Security-Policy (auch nicht Report-Only)");
      if ((h["x-content-type-options"] ?? "").toLowerCase() !== "nosniff") errs.push("header: X-Content-Type-Options nosniff fehlt");
      if (!h["x-frame-options"] && !/frame-ancestors/.test(csp)) errs.push("header: weder X-Frame-Options noch frame-ancestors");
      if (!h["referrer-policy"]) errs.push("header: Referrer-Policy fehlt");
    }
    await page.waitForTimeout(2500);
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(1000);
  } catch (e) {
    errs.push("goto: " + e.message);
  }
  const ok = !errs.length && !fails.length;
  if (!ok) bad++;
  console.log(`${ok ? "OK  " : "FAIL"} ${r} [${status}] ${page.url().replace(base, "")}`);
  for (const f of fails) console.log("   request:", f);
  for (const e of errs) console.log("   fehler: ", e.slice(0, 300));
  await page.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
