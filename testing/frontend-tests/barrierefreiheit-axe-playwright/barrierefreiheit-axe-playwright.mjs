/*
 * Barrierefreiheit automatisch prüfen: axe-core über Playwright, jeder Verstoß ist ein Fehler
 * Wozu:      Fehlender alt-Text, Knopf ohne Namen, fehlendes lang, zu schwacher Kontrast: findet axe in
 *            Sekunden, bevor ein Kunde oder ein Prüfbericht (BFSG, EAA) es findet.
 * Ablauf:    1. Pro Route ein eigener Kontext (axe verlangt eine Seite aus browser.newContext()).
 *            2. Seite laden, einmal ans Ende scrollen (nachgeladene Inhalte), dann analysieren.
 *            3. Nur WCAG-2.1-Regeln A/AA (withTags), keine Best-Practice-Hinweise.
 *            4. Jeder Verstoß: Regel, Gewicht, Anzahl, erstes Element. Exit 1, wenn es welche gibt.
 *            5. Ersetzt nicht das Durchklicken mit Tastatur und Screenreader.
 * Herkunft:  myWebLib webLab/smoke/smoke.mjs (--a11y). Lizenz: @axe-core/playwright und axe-core sind
 *            MPL-2.0, freigegeben nur als devDependency in Tests (siehe AGENTS.md); Playwright Apache-2.0.
 * Braucht:   Node 22, npm i -D playwright @axe-core/playwright, npx playwright install chromium.
 * Starten:   node barrierefreiheit-axe-playwright.mjs            (Demo mit eingebauter Seite)
 *            node barrierefreiheit-axe-playwright.mjs <url> …    (eigene Seiten)
 * Geprüft:   ja, am 2026-12-03 mit Playwright 1.65.2, @axe-core/playwright 4.14.1, chrome-headless-shell
 *            (Playwright-Build 1243, per CHROME_PATH):
 *            die kaputte Demoseite meldet image-alt, button-name, html-has-lang und color-contrast,
 *            die reparierte keinen Verstoß.
 */
import http from 'node:http';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export async function a11yVerstoesse(browser, url) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    await context.close();
    return violations.map((v) => `${v.id} (${v.impact}, ${v.nodes.length}×) ${v.help} – ${v.nodes[0]?.target.join(' ')}`);
}

const urls = process.argv.slice(2);
// CHROME_PATH: vorhandenes Chromium statt des von Playwright geladenen (z. B. in CI-Images)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
let fehler = 0;

if (urls.length) {
    for (const url of urls) {
        const v = await a11yVerstoesse(browser, url);
        console.log(`${v.length ? 'FEHLER' : 'ok    '} ${url}${v.map((x) => `\n  ${x}`).join('')}`);
        fehler += v.length;
    }
} else {
    // Demo: dieselbe Seite einmal kaputt, einmal repariert
    const kaputt = `<!doctype html><html><head><title>Demo</title></head><body><main>
        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button></button>
        <p style="color:#aaa;background:#fff">Hellgrau auf Weiß</p></main></body></html>`;
    const gut = `<!doctype html><html lang="de"><head><title>Demo</title></head><body><main>
        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Logo"><button>Senden</button>
        <p style="color:#595959;background:#fff">Dunkelgrau auf Weiß</p></main></body></html>`;
    const server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url === '/gut' ? gut : kaputt));
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;

    const vk = await a11yVerstoesse(browser, `${base}/kaputt`);
    const ids = vk.map((x) => x.split(' ')[0]).sort();
    console.log(`kaputt: ${vk.length} Verstöße\n  ${vk.join('\n  ')}`);
    const erwartet = ['button-name', 'color-contrast', 'html-has-lang', 'image-alt'];
    if (JSON.stringify(ids) !== JSON.stringify(erwartet)) { console.error(`erwartet ${erwartet}, bekommen ${ids}`); fehler++; }

    const vg = await a11yVerstoesse(browser, `${base}/gut`);
    console.log(`gut: ${vg.length} Verstöße`);
    fehler += vg.length;
    server.close();
}

await browser.close();
process.exit(fehler ? 1 : 0);
