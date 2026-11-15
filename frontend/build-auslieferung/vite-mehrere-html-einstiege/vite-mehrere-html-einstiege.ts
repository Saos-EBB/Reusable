/*
Vite mit mehreren HTML-Einstiegen: Multi-Page ohne Router (vite.config.ts)

Wozu:      Vite baut von sich aus nur `index.html`. Weitere Seiten (Impressum, Datenschutz, eine
           eigenständige Unter-App) funktionieren im Dev-Server sofort, fehlen aber im Build, solange
           sie nicht als Einstieg eingetragen sind. Der Wechsel zwischen den Seiten ist ein normaler
           Seitenaufruf, kein clientseitiges Routing.
Ablauf:    1. Jede HTML-Datei unter `build.rollupOptions.input` eintragen, mit absolutem Pfad.
           2. `preserveEntrySignatures: "strict"`, sobald zwei Einstiege Module teilen.
           3. Optional: Warnungen zu "use client" ausfiltern, Alias für einen Quellordner setzen.
Herkunft:  kev.dev: vite.config.ts; kevdev-casual: vite.config.ts; kevdev-engineering: vite.config.ts
Braucht:   vite 8 (geprüft mit 8.3.8)
Starten:   als `vite.config.ts` in ein Projekt mit index.html, legal.html, app/index.html und
           src/shared.ts legen, dann `npx vite build`.
Geprüft:   ja, am 2026-11-15 mit `npx vite build`: dist/ enthält index.html, legal.html und app/index.html;
           der geteilte Code liegt in einem eigenen Chunk, kein Einstiegs-Chunk importiert einen anderen Einstieg
*/
import { resolve } from "node:path";
import { defineConfig } from "vite";

// Ordner der Konfigurationsdatei (Node >= 20.11). Davor: fileURLToPath(new URL(".", import.meta.url)).
// Relative Pfade würden vom Arbeitsverzeichnis abhängen, aus dem `vite` gestartet wird.
const here = import.meta.dirname;

export default defineConfig({
  resolve: {
    // "@/…" zeigt auf einen Unterordner, praktisch für eingebettete Quellen aus einem anderen Projekt.
    alias: { "@": resolve(here, "src") },
  },
  build: {
    rollupOptions: {
      // Der Schlüssel ist nur der Name des JS-Chunks. Wo die HTML-Datei in dist/ landet, bestimmt
      // ihr Pfad relativ zum Projektordner: app/index.html -> dist/app/index.html.
      input: {
        main: resolve(here, "index.html"),
        legal: resolve(here, "legal.html"),
        app: resolve(here, "app/index.html"),
      },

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

// Was Multi-Page NICHT löst: saubere URLs. `/legal` ohne `.html` braucht eine Regel beim Hoster
// (bei Vercel `cleanUrls`), und im Dev-Server eine kleine Middleware (siehe Eintrag
// vite-dev-middleware-wie-vercel).
