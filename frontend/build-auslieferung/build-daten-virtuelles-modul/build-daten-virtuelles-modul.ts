/*
 * Daten zur Build-Zeit doppelt nutzen: virtuelles Vite-Modul fürs Bundle und fertiges HTML ohne JS
 *
 * Wozu:      Eine JSON-Datei (Einträge, Zeitleiste, Speisekarte) soll im Bundle als Daten landen UND
 *            schon im ausgelieferten HTML lesbar sein: für Suchmaschinen, ohne JS und gegen
 *            Layout-Sprung. Beides aus derselben Quelle, in einem Plugin, ohne zweite Kopie im Repo.
 *            Dazu dasselbe Muster für das Git-Log ("zuletzt geändert"-Liste).
 * Ablauf:    1. load() liest die JSON-Datei und SÄUBERT sie: nur freigegebene Felder gehen raus
 *               (Rohdaten enthalten oft Notizen, interne Links, Entwürfe).
 *            2. resolveId/load: `import items from "virtual:items"` bekommt die gesäuberten Daten.
 *               Das "\0" vor der ID sagt anderen Plugins: virtuell, nicht auf der Platte suchen.
 *            3. addWatchFile(): Im Dev-Server lädt eine Änderung an der JSON-Datei neu.
 *            4. transformIndexHtml ersetzt den Platzhalter <!-- items --> durch eine fertige Liste
 *               (jeder Text escaped) und legt die Daten zusätzlich als <script type="application/json">
 *               ab. Darin wird jedes "<" zu <, damit ein "</script>" im Text den Block nicht beendet.
 *            5. gitLog(): `virtual:git-log` mit den letzten Commits, Zeit in fester Zeitzone formatiert
 *               (die Build-Maschine läuft meist auf UTC), Betreff escaped.
 * Herkunft:  eigenes Projekt (privat): vite.config.ts (Plugin journey-tree) und pages/me/journey-tree/data.ts (sanitize);
 *            myWebLib: skeletons/s2-product/web/vite.config.ts + render.ts (Escape, JSON im HTML),
 *            webLab/vite-plugins/git-log.ts
 * Braucht:   vite (geprüft mit 8.x), Node >= 20.11 (import.meta.dirname), git im PATH (sonst leeres Log).
 * Starten:   als vite.config.ts neben build-daten-virtuelles-modul.html (als index.html) und
 *            data/items.json legen, z. B.
 *              [{ "id": "a", "title": "Erster <Eintrag>", "year": 2024, "note": "intern" }]
 *            dann `npx vite build` und dist/index.html ansehen; `npx vite` für den Dev-Server.
 * Geprüft:   ja, am 2026-12-02 mit vite 8 (`vite build`): dist/index.html enthält die escapete Liste
 *            und den JSON-Block mit <, das Feld "note" fehlt in HTML und Bundle; mit Playwright
 *            (headless Chromium) liest die Seite die Daten aus virtual:items und das Git-Log ohne Fehler.
 *
 * Typen fürs Bundle (z. B. src/virtual.d.ts):
 *   declare module "virtual:items" { const items: { id: string; title: string; year: number | null }[]; export default items; }
 *   declare module "virtual:git-log" { const log: { hash: string; when: string; subject: string }[]; export default log; }
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const root = import.meta.dirname;

// ── Säubern: nur diese Felder gehen ins Bundle und ins HTML ─────────────────
interface Item { id: string; title: string; year: number | null }

function sanitize(raw: unknown): Item[] {
  if (!Array.isArray(raw)) throw new Error("items.json: Liste erwartet");
  return raw
    .filter((r) => r && r.published !== false) // Entwürfe bleiben draußen
    .map((r) => ({
      id: String(r.id),
      title: String(r.title),
      year: typeof r.year === "number" ? r.year : null,
    }));
}

// Für Text und Attribute im HTML.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Für <script type="application/json">: JSON darf "<" enthalten, HTML beendet den Block aber bei "</script".
const jsonForHtml = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

function buildData(file: string): Plugin {
  const ID = "virtual:items";
  const read = () => sanitize(JSON.parse(readFileSync(file, "utf8")));
  return {
    name: "build-data",
    resolveId: (id) => (id === ID ? "\0" + ID : null),
    load(id) {
      if (id !== "\0" + ID) return null;
      this.addWatchFile(file); // Dev: Änderung an der JSON-Datei → neu laden
      return `export default ${JSON.stringify(read())};`;
    },
    transformIndexHtml: {
      // "pre": vor Vites eigener HTML-Verarbeitung, damit eingesetzte Pfade noch mitverarbeitet werden.
      order: "pre",
      handler(html) {
        if (!html.includes("<!-- items -->")) return html;
        const items = read();
        const list = `<ul class="items">${items
          .map((it) => `<li data-id="${esc(it.id)}">${esc(it.title)}${it.year ? ` <small>${it.year}</small>` : ""}</li>`)
          .join("")}</ul>`;
        // Funktion als Ersatz: Ein "$&" im Text würde bei einem String-Ersatz als Muster gelesen.
        return html.replace("<!-- items -->", () =>
          `${list}\n<script type="application/json" id="items-data">${jsonForHtml(items)}</script>`);
      },
    },
  };
}

// ── Git-Log als virtuelles Modul ─────────────────────────────────────────────
function gitLog({ count = 10, timeZone = "Europe/Berlin" } = {}): Plugin {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  // Aus den Teilen zusammensetzen: So rutschen keine Locale-Satzzeichen ("," zwischen Datum und Zeit) hinein.
  const when = (iso: string) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
  };
  const ID = "virtual:git-log";
  return {
    name: "git-log",
    resolveId: (id) => (id === ID ? "\0" + ID : null),
    load(id) {
      if (id !== "\0" + ID) return null;
      let out = "";
      // Flache Klone beim Hoster (z. B. --depth=10) haben nur so viele Commits.
      try { out = execSync(`git log -n ${count} --no-merges --format=%h%x09%cI%x09%s`, { encoding: "utf8" }); } catch { /* kein git */ }
      const commits = out.trim().split("\n").filter(Boolean).map((line) => {
        const [hash, iso, ...rest] = line.split("\t");
        return { hash, when: when(iso), subject: esc(rest.join("\t")) };
      });
      return `export default ${JSON.stringify(commits)};`;
    },
  };
}

export default defineConfig({
  plugins: [buildData(resolve(root, "data/items.json")), gitLog()],
});
