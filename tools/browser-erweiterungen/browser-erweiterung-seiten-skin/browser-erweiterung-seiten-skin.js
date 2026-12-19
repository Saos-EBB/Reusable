/*
Minimal-Erweiterung (Manifest V3), die einer fremden Seite ein eigenes Aussehen gibt – JS-Teil

Wozu:      Eine fremde Web-App soll aussehen wie der eigene Desktop. CSS allein reicht für die Oberfläche
           (siehe browser-erweiterung-seiten-skin.css). Manche Farben stecken aber in JavaScript-Objekten
           der Seite (z. B. Farbskalen, die auf ein Canvas gemalt werden). Dieses Skript läuft IN der Seite
           und ruft deren eigene Funktionen auf.
Ablauf:    1. manifest.json (unten) meldet zwei Content-Scripts an: CSS bei document_start, JS bei document_idle.
           2. Das JS läuft mit "world": "MAIN", also im selben JavaScript-Kontext wie die Seite.
           3. Die Seite baut ihre Objekte erst nach und nach auf -> alle 500 ms nachsehen, höchstens 60-mal.
           4. Sind sie da: eigene Farbskalen setzen, aber nur wenn sie abweichen (kein unnötiges Neuzeichnen).
           5. Erweiterung ungepackt laden: chrome://extensions -> Entwicklermodus -> „Entpackte Erweiterung laden“,
              oder beim Start:  chromium --user-data-dir=/pfad/eigenes-profil --load-extension=/pfad/ordner --app=https://example.com/
Herkunft:  eigenes Projekt (privat): apps/windy-skin/manifest.json, apps/windy-skin/farben.js, apps/windy-skin/saos.css,
           bin/saos-windy
Braucht:   Chromium/Brave ab Version 111 ("world": "MAIN" im Manifest). Geprüft mit Playwright-Chromium.
Starten:   Ordner mit drei Dateien anlegen: manifest.json (Inhalt siehe unten), diese Datei, die CSS-Datei.
           Dann wie in Schritt 5 laden.
Geprüft:   siehe Statuszeile am Dateiende (GEPRUEFT).

manifest.json (muss genau so heißen und neben den beiden Dateien liegen; JSON erlaubt keine Kommentare):

    {
      "manifest_version": 3,
      "name": "Seiten-Skin",
      "version": "1.0",
      "content_scripts": [
        {
          "matches": ["https://example.com/*", "https://www.example.com/*"],
          "css": ["browser-erweiterung-seiten-skin.css"],
          "run_at": "document_start"
        },
        {
          "matches": ["https://example.com/*", "https://www.example.com/*"],
          "js": ["browser-erweiterung-seiten-skin.js"],
          "run_at": "document_idle",
          "world": "MAIN"
        }
      ]
    }

Fallstricke:
- Ohne "world": "MAIN" läuft ein Content-Script in einer "isolierten Welt": gleiches DOM, aber eigenes
  `window`. `window.app` der Seite wäre dort undefined, egal wie lange man wartet.
- In der MAIN-World gibt es dafür KEINE chrome.*-APIs (kein chrome.storage, kein chrome.runtime). Braucht man
  beides, nimmt man zwei Skripte und lässt sie über window.postMessage reden.
- In der MAIN-World sieht die Seite alles, was man an `window` hängt. Deshalb alles in eine IIFE packen.
- CSS bei document_start, sonst blitzt beim Laden kurz das Original-Aussehen auf. JS bei document_idle,
  weil die Objekte der Seite vorher sicher noch nicht da sind.
- "matches" eng fassen. Keine "permissions" nötig: Content-Scripts brauchen nur das Match-Muster.
- --load-extension wirkt nur beim Start eines neuen Browser-Prozesses. Läuft der Browser schon mit demselben
  Profil, wird der Schalter ignoriert -> eigenes --user-data-dir für das App-Fenster verwenden.
- Man hängt an internen Namen der Seite. Nach einem Update der Seite kann das still kaputtgehen: darum unten
  jede Annahme prüfen und im Zweifel nichts tun, statt Fehler zu werfen.
*/
(() => {
  "use strict";

  // Eigene Skalen: Liste aus [Wert, CSS-Farbe]. Namen = Ebenen der Seite.
  const DARK = "rgb(13,11,17)";
  const SCALES = {
    rain: [[0, DARK], [2, "rgb(86,34,115)"], [10, "rgb(205,87,255)"], [50, "rgb(255,255,255)"]],
    wind: [[0, DARK], [9, "rgb(86,34,115)"], [15, "rgb(205,87,255)"], [100, "rgb(255,255,255)"]],
    // Halbtransparent: unter schwachem Signal soll die Karte sichtbar bleiben.
    radar: [[0, "rgba(0,0,0,0)"], [20, "rgba(122,47,160,0.9)"], [50, "rgba(245,245,246,1)"]],
  };

  // Die (gedachte) Seite erwartet [wert, [r, g, b, a 0–255]] statt CSS-Text -> umrechnen.
  const toRgba = (css) => {
    const [r, g, b, a = 1] = css.match(/[\d.]+/g).map(Number);
    return [r, g, b, Math.round(a * 255)];
  };
  const convert = (scale) => scale.map(([value, css]) => [value, toRgba(css)]);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // true = erledigt, false = Seite noch nicht so weit.
  async function apply() {
    const colors = window.app && window.app.colors;
    // Jede Annahme über die fremde Seite prüfen (optional chaining reicht nicht für "ist eine Funktion").
    if (!colors || !colors.rain || typeof colors.rain.setCustomScale !== "function") return false;

    for (const [layer, scale] of Object.entries(SCALES)) {
      const target = colors[layer];
      const wanted = convert(scale);
      // Nur setzen, wenn es abweicht: sonst zeichnet die Seite bei jedem Laden unnötig neu.
      if (target && !same(target.customScale, wanted)) await target.setCustomScale(wanted);
    }
    // Markierung fürs CSS und zum Nachsehen in den DevTools.
    document.documentElement.dataset.skin = "applied";
    return true;
  }

  // Polling mit zwei Sicherungen:
  // - `running`: apply() ist async und kann länger als 500 ms dauern; ohne Sperre liefen zwei Durchgänge parallel.
  // - `tries`: nach 30 s aufgeben, statt ewig einen Timer laufen zu lassen, falls die Seite umgebaut wurde.
  let tries = 0, running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      if ((await apply()) || ++tries > 60) clearInterval(timer);
    } catch (err) {
      clearInterval(timer);                 // interne API hat sich geändert: aufhören, Seite nicht stören
      console.warn("Seiten-Skin: Farbskalen nicht gesetzt:", err);
    } finally {
      running = false;
    }
  }, 500);
})();
// GEPRUEFT: ja, am 2026-11-16: als entpackte Erweiterung in Playwright-Chromium geladen (Match auf eine lokale
// Testseite unter http://localhost umgestellt); die Testseite legt window.app verzögert an. Skalen wurden
// gesetzt, <html data-skin="applied">, keine Konsolenfehler. Gegengeprüft ohne "world": "MAIN": nichts passiert.
