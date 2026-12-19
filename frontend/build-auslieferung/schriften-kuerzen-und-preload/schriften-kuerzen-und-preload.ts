/*
 * Vite-Plugins für Webfonts: @font-face auf die benutzten Zeichen kürzen, Preload für die erste Ansicht
 *
 * Wozu:      Fontsource liefert eine CJK-Schrift als rund 120 @font-face-Blöcke mit je eigener
 *            unicode-range (zusammen ~200 KB CSS). Das CSS lädt blockierend, auch wenn die Seite nur
 *            zehn japanische Zeichen zeigt. trimFontFaces wirft zur Bauzeit jeden Block weg, dessen
 *            Bereich kein Zeichen aus den eigenen Quellen trifft. Am Rendern ändert das nichts: Ein
 *            Schnitt, dessen Zeichen nie vorkommen, würde der Browser ohnehin nie laden.
 *            fontPreload schreibt <link rel="preload"> für die woff2 der ersten Ansicht ins HTML; die
 *            Dateinamen tragen erst nach dem Build einen Hash, deshalb sucht es sie im Bundle.
 * Ablauf:    1. trimFontFaces (nur Build) hängt sich mit transform() an die CSS-Datei, die die
 *               Fontsource-Stylesheets importiert. Vite hat die @import dort schon aufgelöst.
 *            2. Es sammelt alle Zeichen aus den angegebenen Ordnern/Dateien (plus extraText),
 *               Latein U+0020–U+024F immer dazu.
 *            3. Pro @font-face der genannten Familien: unicode-range zerlegen; trifft kein Zeichen,
 *               fällt der Block weg. Bereiche mit Wildcard (U+4??) und Blöcke ohne range bleiben.
 *            4. fontPreload (transformIndexHtml, "post") sucht im fertigen Bundle die Dateien zu den
 *               Mustern und setzt die Tags hinter </title>. Im Dev-Server gibt es kein Bundle: nichts.
 * Herkunft:  myWebLib: webLab/vite-plugins/font-faces.ts (aus eigenes Projekt (privat): vite.config.ts)
 * Braucht:   vite (geprüft mit 8.x), Node >= 20; Schriften z. B. als @fontsource/noto-sans-jp.
 * Starten:   in vite.config.ts einbinden (Beispiel unten), dann `npx vite build`.
 * Geprüft:   ja, am 2026-12-02 mit vite 8 und @fontsource/noto-sans-jp (400): Seite mit "我" und
 *            Latein, das gebaute CSS hat statt 124 nur noch 25 @font-face-Blöcke (viele CJK-Schnitte
 *            enthalten auch Satzzeichen aus dem Latein-Bereich und bleiben deshalb); der Preload-Tag
 *            steht in dist/index.html hinter </title>.
 *
 * Fallstricke:
 *  - Die woff2 aller Schnitte landen trotzdem in dist/ (Vite gibt sie vor diesem Schritt aus).
 *    Das kostet nur Platz auf dem Server, kein Laden im Browser.
 *  - Text, der zur Laufzeit dazukommt (API, Nutzereingaben, Git-Log), steht nicht in den Quellen.
 *    Dann über extraText mitgeben oder die Familie gar nicht kürzen.
 *  - Nur Schriften der ERSTEN Ansicht vorladen. Jeder Preload konkurriert mit CSS und Bildern;
 *    ein unbenutzter Preload erzeugt zudem eine Konsolenwarnung.
 *  - `crossorigin` am Preload ist Pflicht, auch bei derselben Herkunft: Schriften werden im
 *    CORS-Modus geholt, ohne das Attribut lädt der Browser die Datei zweimal.
 *
 *   // vite.config.ts
 *   export default defineConfig({
 *     plugins: [
 *       trimFontFaces({ cssFile: /src\/base\.css$/, families: ["Noto Sans JP"], scan: ["src", "index.html"] }),
 *       fontPreload({ page: /index\.html$/, fonts: [/^assets\/noto-sans-jp-\d+-400-normal-[\w-]+\.woff2$/] }),
 *     ],
 *   });
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

export interface TrimFontFacesOptions {
  /** Die CSS-Datei, in die die Fontsource-Stylesheets importiert werden (Pfad-Muster). */
  cssFile: RegExp;
  /** Schriftfamilien, deren Schnitte gekürzt werden; andere bleiben unberührt. */
  families: string[];
  /** Ordner oder Dateien, in denen nach verwendeten Zeichen gesucht wird. */
  scan: string[];
  /** Zusatztext, der nicht in Dateien steht (Datenbank-Texte, Git-Log). */
  extraText?: string;
  /** Welche Dateiendungen gelesen werden. */
  extensions?: RegExp;
  root?: string;
}

function collect(path: string, ext: RegExp, out: string[]) {
  if (statSync(path).isDirectory()) {
    for (const e of readdirSync(path, { withFileTypes: true })) collect(join(path, e.name), ext, out);
  } else if (ext.test(path)) {
    out.push(path);
  }
}

/** Behält pro Familie nur die @font-face-Blöcke, deren unicode-range ein verwendetes Zeichen trifft. */
export function trimFontFaces(o: TrimFontFacesOptions): Plugin {
  const root = o.root ?? process.cwd();
  const ext = o.extensions ?? /\.(ts|html|css|json|md)$/;
  const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const familyRe = new RegExp(`font-family:\\s*["']?(${o.families.map(escRe).join("|")})`);
  return {
    name: "trim-font-faces",
    apply: "build", // im Dev-Server alles behalten: neue Zeichen sollen sofort funktionieren
    // Auf der CSS-Datei selbst: Der Datei-Hash im Build deckt damit das gekürzte Ergebnis ab.
    // Die woff2-Dateien hat Vites CSS-Schritt da schon ausgegeben; sie liegen weiter in dist/,
    // werden aber nie mehr angefragt.
    transform(code, id) {
      if (!o.cssFile.test(id.replace(/\\/g, "/").split("?")[0])) return null;
      const files: string[] = [];
      for (const p of o.scan) collect(resolve(root, p), ext, files);
      const text = files.map((f) => readFileSync(f, "utf8")).join("") + (o.extraText ?? "");
      // [...text] zerlegt nach Codepoints, nicht nach UTF-16-Einheiten (wichtig für Emoji, seltene Kanji).
      const used = new Set([...text].map((c) => c.codePointAt(0)!));
      for (let c = 0x20; c < 0x250; c++) used.add(c); // Latein, Latein-1, Latein Erweitert A/B
      const hit = (range: string) =>
        range.split(",").some((r) => {
          const [a, b] = r.trim().replace(/^U\+/i, "").split("-");
          if (a.includes("?")) return true; // Wildcard-Bereich: sicherheitshalber behalten
          const lo = parseInt(a, 16);
          const hi = b ? parseInt(b, 16) : lo;
          for (const c of used) if (c >= lo && c <= hi) return true;
          return false;
        });
      const out = code.replace(/@font-face\s*\{[^}]*\}/g, (face) => {
        if (!familyRe.test(face)) return face;
        const range = /unicode-range:([^;}]+)/.exec(face);
        return !range || hit(range[1]) ? face : "";
      });
      return { code: out, map: null };
    },
  };
}

export interface FontPreloadOptions {
  /** Welche HTML-Seiten (Dateipfad-Muster) die Preloads bekommen. */
  page: RegExp;
  /** Muster der Bundle-Dateinamen, z. B. /^assets\/inter-latin-400-normal-[\w-]+\.woff2$/. */
  fonts: RegExp[];
}

/** Schreibt `<link rel="preload" as="font">` für die gefundenen Dateien hinter </title>. Nur im Build. */
export function fontPreload(o: FontPreloadOptions): Plugin {
  return {
    name: "font-preload",
    transformIndexHtml: {
      order: "post", // erst dann ist ctx.bundle mit den gehashten Namen da
      handler(html, ctx) {
        if (!ctx.bundle || !o.page.test((ctx.filename ?? "").replace(/\\/g, "/"))) return html;
        const names = Object.keys(ctx.bundle);
        const tags = o.fonts
          .map((re) => names.find((n) => re.test(n)))
          .filter((n): n is string => !!n)
          .map((n) => `<link rel="preload" href="/${n}" as="font" type="font/woff2" crossorigin>`);
        return tags.length ? html.replace("</title>", () => `</title>\n    ${tags.join("\n    ")}`) : html;
      },
    },
  };
}
