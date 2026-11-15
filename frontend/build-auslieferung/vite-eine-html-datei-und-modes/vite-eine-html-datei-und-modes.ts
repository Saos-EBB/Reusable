/*
Ganze App als eine einzige HTML-Datei bauen, zweiter Build über `--mode` (vite.config.ts)

Wozu:      Manche Ziele nehmen nur eine Datei an (Anhang, Einbettung, Offline-Weitergabe, itch.io).
           `vite-plugin-singlefile` schreibt JS und CSS direkt in die HTML-Datei. Über `--mode` baut
           dieselbe Konfiguration eine zweite, getrennte Seite (z. B. ein internes Testlabor) in einen
           eigenen Ordner, ohne zweite Konfigurationsdatei.
Ablauf:    1. Konfiguration als Funktion schreiben, sie bekommt `mode`.
           2. Standard-Modus: Einstieg `index.html`, Ausgabe `dist/`.
           3. Modus `lab`: Einstieg `lab.html`, Ausgabe `dist-lab/`.
           4. Das Plugin inlined in beiden Fällen alle Skripte und Stylesheets.
Herkunft:  AoeGrinder: vite.config.ts, package.json (Scripts)
Braucht:   vite 8, vite-plugin-singlefile 2 (geprüft mit 8.3.8 / 2.3.4)
Starten:   als `vite.config.ts` neben `index.html` und `lab.html` legen.
             npx vite build              -> dist/index.html
             npx vite build --mode lab   -> dist-lab/lab.html
           In package.json: "build": "vite build", "build:lab": "vite build --mode lab"
           Im Dev-Server (`npx vite`) braucht es den Modus nicht: die zweite Seite liegt unter /lab.html.
Geprüft:   ja, am 2026-11-15: beide Builds ausgeführt; jeder Ausgabeordner enthält genau eine Datei ohne
           <script src> und ohne <link rel="stylesheet">, die Seite läuft per file:// in Chromium
*/
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig(({ mode }) => ({
  // Das Plugin setzt selbst die nötigen Build-Optionen (kein Code-Splitting, alles inline).
  // Fallstrick: es kann pro Build nur EINEN HTML-Einstieg zu einer Datei machen. Zwei Seiten heißt
  // deshalb zwei Builds, nicht zwei Einträge in `input`.
  plugins: [viteSingleFile()],
  build:
    mode === "lab"
      ? {
          // Eigener Ordner: Vite leert das Ausgabeverzeichnis vor jedem Build, der zweite Build
          // würde sonst das Ergebnis des ersten löschen.
          outDir: "dist-lab",
          rollupOptions: { input: "lab.html" },
        }
      : {},
  // Hinweise:
  // - `mode` wählt auch die .env-Datei (.env.lab) und steht im Code als import.meta.env.MODE.
  //   Ein eigener Modus ist kein Dev-Build: Minify bleibt an, solange man `vite build` ruft.
  // - Bilder und Schriften werden nur bis `build.assetsInlineLimit` eingebettet. Was größer ist,
  //   landet als eigene Datei daneben; für wirklich eine Datei alles als Daten-URL importieren
  //   oder das Limit hochsetzen.
  // - Dynamische Imports werden mit eingebettet, Lazy Loading gibt es in einer Datei nicht.
}));
