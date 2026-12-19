/*
Vite mit mehreren HTML-Einstiegen: Multi-Page ohne Router, saubere URLs (vite.config.ts)

Wozu:      Vite baut von sich aus nur `index.html`. Weitere Seiten (Impressum, Datenschutz, eine
           eigenständige Unter-App) funktionieren im Dev-Server sofort, fehlen aber im Build, solange
           sie nicht als Einstieg eingetragen sind. Der Wechsel zwischen den Seiten ist ein normaler
           Seitenaufruf, kein clientseitiges Routing. Dazu: Jede Seite liegt in ihrem eigenen Ordner
           (HTML plus ihr Code), die URL hängt trotzdem nicht am Ordner.
Ablauf:    1. Eine Tabelle PAGES: URL-Name -> Ordner. Neue Seite = Ordner + eine Zeile.
           2. pageInputs() macht daraus build.rollupOptions.input (absolute Pfade).
           3. `preserveEntrySignatures: "strict"`, sobald zwei Einstiege Module teilen.
           4. Vite schreibt dist/pages/<ordner>/index.html. Das Plugin pageUrls verschiebt jede Seite
              nach dem Schreiben (writeBundle) nach dist/<URL-Name>.html und löscht dist/pages/.
              Mit `cleanUrls` beim Hoster (Vercel) wird daraus /impressum statt /impressum.html.
           5. pageRoutes bildet dieselben URLs im Dev-Server (Quellordner) und in `vite preview`
              (dist/<name>.html) nach, damit /impressum überall gleich funktioniert.
           6. Optional: Warnungen zu "use client" ausfiltern, Alias für einen Quellordner setzen.
Herkunft:  eigenes Projekt (privat): vite.config.ts (PAGES, page-urls, site-routes); eigenes Projekt (privat): vite.config.ts;
           eigenes Projekt (privat): vite.config.ts; myWebLib: webLab/vite-plugins/page-urls.ts
Braucht:   vite 8 (geprüft mit 8.x), Node >= 20.11 (import.meta.dirname).
Starten:   als `vite.config.ts` in ein Projekt mit pages/home/index.html, pages/legal/impressum/index.html,
           pages/app/index.html und src/shared.ts legen, dann `npx vite build`, `npx vite preview`.
           Script-Tags in den Seiten mit absolutem Pfad: <script type="module" src="/pages/home/main.ts">.
Geprüft:   ja, am 2026-12-02 mit `npx vite build` und `npx vite preview` (vite 8): dist/ enthält
           home.html, impressum.html und app/index.html, kein dist/pages/; der geteilte Code liegt in
           einem eigenen Chunk; /, /impressum und /app/ liefern im Preview- und im Dev-Server die
           richtige Seite (curl). Assets der Seiten bleiben gültig, weil Vite absolute Pfade (/assets/…)
           schreibt; mit `base: "./"` wären die Pfade nach dem Verschieben falsch.
*/
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defineConfig, type Connect, type Plugin } from "vite";

// Ordner der Konfigurationsdatei (Node >= 20.11). Davor: fileURLToPath(new URL(".", import.meta.url)).
// Relative Pfade würden vom Arbeitsverzeichnis abhängen, aus dem `vite` gestartet wird.
const here = import.meta.dirname;

// URL-Name -> Ordner mit index.html. "app/index" wird zu dist/app/index.html, also /app/.
const PAGES: Record<string, string> = {
  home: "pages/home",
  impressum: "pages/legal/impressum",
  "app/index": "pages/app",
};
// Wohin "/" zeigt.
const START = "home";

// Der Schlüssel ist nur der Name des JS-Chunks; "/" darf darin nicht vorkommen.
const pageInputs = (pages: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(pages).map(([name, dir]) => [name.replace("/index", "").replace(/\//g, "-"), resolve(here, dir, "index.html")]),
  );

/** Legt jede gebaute Seite unter ihrem URL-Namen ab. Nur im Build. */
function pageUrls(pages: Record<string, string>): Plugin {
  return {
    name: "page-urls",
    apply: "build",
    // writeBundle: Die Dateien liegen da schon auf der Platte. In generateBundle ließe sich stattdessen
    // der fileName im Bundle umbenennen; dann muss man aber auch die Pfade im HTML selbst nachziehen.
    writeBundle(options) {
      const out = options.dir ?? resolve(here, "dist");
      for (const [name, dir] of Object.entries(pages)) {
        const to = join(out, `${name}.html`);
        mkdirSync(dirname(to), { recursive: true });
        renameSync(join(out, dir, "index.html"), to);
      }
      rmSync(join(out, "pages"), { recursive: true, force: true });
    },
  };
}

/** Dieselben URLs im Dev-Server (Quellen) und in `vite preview` (Build). */
function pageRoutes(pages: Record<string, string>): Plugin {
  const route = (built: boolean): Connect.NextHandleFunction => (req, _res, next) => {
    const [path, query = ""] = (req.url ?? "/").split(/(?=[?#])/);
    const name = path === "/" ? START : path.replace(/^\//, "").replace(/\.html$/, "").replace(/\/$/, "/index");
    if (pages[name]) req.url = built ? `/${name}.html${query}` : `/${pages[name]}/index.html${query}`;
    next();
  };
  return {
    name: "page-routes",
    configureServer: (server) => { server.middlewares.use(route(false)); },
    configurePreviewServer: (server) => { server.middlewares.use(route(true)); },
  };
}

export default defineConfig({
  plugins: [pageRoutes(PAGES), pageUrls(PAGES)],
  // Ohne index.html im Projektordner fällt Vites SPA-Fallback weg; unbekannte Pfade geben 404.
  appType: "mpa",
  resolve: {
    // "@/…" zeigt auf einen Unterordner, praktisch für eingebettete Quellen aus einem anderen Projekt.
    alias: { "@": resolve(here, "src") },
  },
  build: {
    rollupOptions: {
      input: pageInputs(PAGES),

      // Fallstrick: Teilen sich zwei Einstiege ein Modul, darf der Bundler geteilte Helfer in den
      // Chunk eines der Einstiege legen. Die andere Seite importiert dann diesen Chunk und führt
      // dabei dessen Startcode mit aus: auf Seite A bootet plötzlich die App von Seite B.
      // "strict" verbietet, dass ein Einstiegs-Chunk mehr exportiert als der Einstieg selbst;
      // Geteiltes bekommt dadurch einen eigenen Chunk.
      preserveEntrySignatures: "strict",

      // "use client" (React-Quellen, die für Next.js geschrieben wurden) bedeutet außerhalb von
      // Next nichts. Der Bundler entfernt die Direktive und warnt pro Datei; das darf leise sein.
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
    },
  },
});

// Beim Hoster: Vercel mit `"cleanUrls": true` liefert dist/impressum.html unter /impressum aus und
// leitet /impressum.html dorthin um. "/" auf die Startseite: eine Rewrite-Regel { "source": "/",
// "destination": "/home" } (siehe Eintrag vite-dev-middleware-wie-vercel für Redirects im Dev-Server).
