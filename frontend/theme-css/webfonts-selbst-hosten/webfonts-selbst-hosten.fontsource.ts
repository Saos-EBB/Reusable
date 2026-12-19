/*
  Webfonts selbst hosten, Variante Fontsource: Schriften als npm-Pakete, Vite am Inlinen hindern

  Wozu:      Schriften kommen als npm-Pakete (@fontsource/…) und werden wie jede andere Abhängigkeit
             installiert, versioniert und mit ausgeliefert. Es geht keine Anfrage an einen Schrift-Dienst.
             Diese Datei ist die Vite-Konfiguration dazu; ohne sie macht Vite den Vorteil der Pakete
             teilweise zunichte.
  Ablauf:    1. npm i @fontsource/ibm-plex-sans (feste Schnitte) bzw. @fontsource-variable/onest (variabel)
             2. Im Einstieg importieren (siehe „Einstieg“ unten), vor dem eigenen Stylesheet.
             3. Im CSS den Familiennamen des Pakets benutzen.
             4. Diese Konfiguration: Schriftdateien nie als Base64 ins CSS einbetten.
  Herkunft:  eigenes Projekt (privat): vite.config.ts, src/main.ts, src/fonts.d.ts; eigenes Projekt (privat): src/main.ts
  Braucht:   vite 5.1 oder neuer (assetsInlineLimit als Funktion), ein @fontsource-Paket
  Starten:   als vite.config.ts ins Projekt legen, oder: npx vite build --config webfonts-selbst-hosten.fontsource.ts
  Geprüft:   ja, am 2026-11-16 in einem Temp-Projekt (vite 8.3, @fontsource/ibm-plex-sans,
             @fontsource-variable/martian-mono, @fontsource/big-shoulders-display): Build mit dieser Datei
             ergibt 0 eingebettete Schriften, 34 Schriftdateien in dist/assets, CSS 6,8 KB. Derselbe Build
             ohne die Einstellung bettet eine Datei (unter 4 KB) ein: 33 Dateien, CSS 11,0 KB.

  Einstieg (src/main.ts), gehört NICHT in diese Datei:

      // Feste Schnitte: pro Stärke/Stil ein Import. Der Paket-Standard ('@fontsource/ibm-plex-sans')
      // bringt nur 400 normal mit. Jeden Schnitt, den das CSS benutzt, einzeln importieren; fehlt
      // einer, rechnet der Browser Fett oder Kursiv künstlich.
      import '@fontsource/ibm-plex-sans/400.css'
      import '@fontsource/ibm-plex-sans/400-italic.css'
      import '@fontsource/ibm-plex-sans/600.css'
      // Variable Schrift: ein Import für alle Stärken
      import '@fontsource-variable/onest'
      import './style.css'

  Im CSS:

      body { font-family: 'IBM Plex Sans', system-ui, sans-serif; }
      h1   { font-family: 'Onest Variable', system-ui, sans-serif; }   // variable Pakete hängen „ Variable“ an

  Fallstrick TypeScript: Manche Pakete exportieren ihre Schnitte nur über "./*" (Import dann ohne .css:
  '@fontsource/big-shoulders-display/700'). TypeScript findet dafür keine Typen und meldet einen Fehler.
  Abhilfe ist eine Zeile in src/fonts.d.ts:

      declare module '@fontsource/big-shoulders-display/*'
*/

import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    // Vite bettet Dateien unter 4 KB als Base64 direkt ins CSS ein, um Anfragen zu sparen. Welche Dateien
    // eines Pakets darunter fallen, ändert sich mit jeder Paketversion; darum nach Dateityp regeln. Bei Schriften
    // ist das falsch herum: Fontsource teilt jede Schrift in viele kleine Dateien nach Schriftsystem
    // (latin, latin-ext, kyrillisch, griechisch, vietnamesisch …), jede mit unicode-range. Der Browser
    // lädt davon nur, was die Seite an Zeichen wirklich enthält. Eingebettet landen dagegen ALLE im CSS,
    // das der Browser vollständig laden muss, bevor er überhaupt zeichnet, und Base64 macht sie noch ein
    // Drittel größer.
    // false = nie einbetten, undefined = Vites normale Grenze für alles andere (Icons, kleine Bilder).
    assetsInlineLimit: (filePath) => (/\.(woff2?|ttf|otf)$/.test(filePath) ? false : undefined),
  },
})
