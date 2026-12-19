// ==UserScript==
// @name         Zwei Frames per postMessage (Beispiel)
// @namespace    example
// @version      1.0.0
// @description  Top-Frame und Cross-Origin-Player-iframe sprechen per postMessage
// @match        *://*/*
// @grant        none
// @run-at       document-end
// ==/UserScript==

/*
Userscript über zwei Frames: Top-Frame und Cross-Origin-Player-iframe sprechen per postMessage

Wozu:      Eine Seite bettet ihren Videoplayer als iframe von einer ANDEREN, wechselnden Domain ein. Das
           Userscript soll beides können: im iframe das Video steuern, im Top-Frame navigieren und Fortschritt
           anzeigen. Wegen der Same-Origin-Policy kommt keiner an das DOM des anderen. Darum läuft dasselbe
           Skript in beiden Frames und die beiden Hälften schicken sich Nachrichten.
Ablauf:    1. `@match` mit Wildcard für alle URLs (siehe Metablock oben; der Stern-Schrägstrich würde diesen
              Kommentar beenden, darum hier nicht ausgeschrieben): die Player-Domain ist vorher nicht bekannt, also überall injizieren.
           2. Als Erstes feststellen, wo man ist: Top-Frame der bekannten Seite / irgendein iframe / fremde Seite.
           3. Fremde Top-Level-Seite -> sofort `return`. Ohne das liefe das Skript auf jeder Webseite.
           4. Top-Frame: auf `message` hören, Absender prüfen (Marke + ev.source ist eines der eigenen iframes).
           5. iframe: warten, bis ein <video> existiert (MutationObserver mit Zeitlimit), dann Ereignisse des
              Videos als Nachrichten an window.top schicken – mit dem Origin der bekannten Seite als Ziel.
Herkunft:  eigenes Projekt (privat): AniScriptV1.0.0.js (Kopfkommentar mit den Erkenntnissen, Frame-Erkennung, früher Ausstieg,
           message-Listener im Top-Frame, Video finden per MutationObserver)
Braucht:   Userscript-Manager, der auch in Sub-iframes injiziert (laut Quelle: ScriptCat ja; Tampermonkey 5.5.0
           unter Brave nicht). Die Erweiterung braucht Zugriff auf ALLE Websites, weil die iframe-Domain wechselt.
Starten:   Im Userscript-Manager einfügen. TOP_ORIGIN unten auf die eigene Seite stellen.
Geprüft:   ja, am 2026-11-16 mit Playwright-Chromium: zwei lokale Server (localhost und 127.0.0.1 = zwei Origins),
           Skript in beiden Seiten am Ende von <body> eingebunden (TOP_ORIGIN auf den Testserver gestellt).
           Video wird verzögert eingefügt; PROGRESS/ENDED kommen im Top-Frame an, eine gefälschte Nachricht von
           einem fremden Fenster wird verworfen, auf einer fremden Seite passiert nichts. Nicht in einem echten
           Userscript-Manager installiert.

Erkenntnisse aus dem Original (dort teuer erkauft, deshalb hier festgehalten):
- Nicht jeder Manager injiziert in Sub-iframes. Wenn im iframe "nichts passiert": zuerst das prüfen.
- postMessage ist der einzige Weg, der ohne Bibliothek und cross-origin funktioniert. Geteilter GM-Storage ginge
  auch, ist aber asynchron/gepollt und braucht @grant.
- Das <video> ist bei document-end oft noch nicht im DOM (Player baut sich per JS auf) -> MutationObserver.
- Manche Player laden die Quelle erst nach einem Klick auf ihren großen Play-Knopf; `video.play()` allein
  reicht dann nicht (networkState bleibt 0). Dann einmalig, mit Bedingung, auf den Knopf klicken.
- Autoplay mit Ton blockt der Browser. Erst `video.muted = true`, dann `play()`; beim ersten Klick entmuten.
- Player-Seiten überschreiben teils `console`. Zum Debuggen Meldungen an den Top-Frame schicken.

Sicherheit (im Original fehlte das):
- Empfänger: `ev.data` kann von JEDEM Fenster kommen. Marke prüfen reicht nicht, die kann jeder mitschicken.
  Zusätzlich prüfen, dass `ev.source` das contentWindow eines iframes der eigenen Seite ist.
- Sender: als targetOrigin nicht "*" angeben, wenn der Empfänger bekannt ist. Mit "*" bekäme auch eine
  fremde Seite die Nachricht, falls der Player dort eingebettet wird.
- Nachrichten nur als Daten behandeln (Zahlen prüfen), nie als Code oder HTML.
*/
(function () {
  "use strict";

  const MARK = "EXAMPLE_FRAME_BRIDGE";          // Marke: erkennt eigene Nachrichten zwischen fremden
  const TOP_ORIGIN = "https://example.com";     // die bekannte Seite (Top-Frame)

  // ---------- 1. Wo läuft diese Kopie des Skripts? ----------
  const inIframe = window.self !== window.top;  // im Top-Frame sind beide dasselbe Objekt
  const isKnownSite = location.origin === TOP_ORIGIN;

  // ---------- 2. Top-Frame der bekannten Seite ----------
  if (!inIframe && isKnownSite) {
    const ownFrames = () => [...document.querySelectorAll("iframe")].map((f) => f.contentWindow);

    window.addEventListener("message", (ev) => {
      const d = ev.data;
      if (!d || d[MARK] !== true) return;               // fremde Nachricht (Werbung, Analytics, …)
      if (!ownFrames().includes(ev.source)) return;     // nicht von einem unserer iframes -> verwerfen
      // ev.origin lässt sich hier NICHT gegen eine Liste prüfen (die Player-Domain wechselt), deshalb ev.source.

      if (d.action === "PROGRESS" && Number.isFinite(d.fraction)) {
        const pct = Math.round(Math.min(Math.max(d.fraction, 0), 1) * 100);
        document.documentElement.dataset.progress = String(pct); // hier: Link einfärben, speichern, …
      }
      if (d.action === "ENDED") {
        document.documentElement.dataset.ended = "1";            // hier: zur nächsten Folge navigieren
      }
    });
    return;
  }

  // ---------- 3. Fremde Top-Level-Seite: nichts zu tun ----------
  // Wegen des Wildcard-@match landet das Skript auf jeder Seite. Dieser frühe Ausstieg ist der Grund,
  // warum das vertretbar ist. Er muss VOR allem stehen, was Listener oder DOM-Elemente anlegt.
  if (!inIframe) return;

  // ---------- 4. Irgendein iframe: nur aktiv werden, wenn ein Video auftaucht ----------
  // Auch Werbe-iframes landen hier. Solange kein <video> erscheint, passiert außer dem Beobachter nichts,
  // und der schaltet sich nach 15 s selbst ab.
  function send(action, extra) {
    try {
      // window.top statt window.parent: der Player kann zwei iframes tief stecken.
      window.top.postMessage({ [MARK]: true, action, ...extra }, TOP_ORIGIN);
      // Ist der Top-Frame nicht TOP_ORIGIN (Player woanders eingebettet), verwirft der Browser die
      // Nachricht stillschweigend. Genau das ist gewollt.
    } catch {
      /* Fenster weg */
    }
  }

  function onVideo(video) {
    let lastSent = 0;
    video.addEventListener("timeupdate", () => {
      // timeupdate feuert mehrmals pro Sekunde -> drosseln, sonst flutet man den Top-Frame.
      const now = Date.now();
      if (!video.duration || now - lastSent < 1000) return;
      lastSent = now;
      send("PROGRESS", { fraction: video.currentTime / video.duration });
    });
    video.addEventListener("ended", () => send("ENDED"));
  }

  const existing = document.querySelector("video");
  if (existing) {
    onVideo(existing);
  } else {
    const observer = new MutationObserver(() => {
      const video = document.querySelector("video");
      if (video) {
        observer.disconnect();          // gefunden: nicht weiter jede DOM-Änderung beobachten
        onVideo(video);
      }
    });
    // subtree: der Player hängt das Video irgendwo tief ein, nicht direkt unter <body>.
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 15000);   // Zeitlimit: iframes ohne Video nicht ewig beobachten
  }
})();
