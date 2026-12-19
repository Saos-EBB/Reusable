// ==UserScript==
// @name         Einstellungen mit GM-Storage (Beispiel)
// @namespace    example
// @version      1.0.0
// @description  Defaults-Objekt, Persistenz mit GM_getValue/GM_setValue, ein Tasten-Listener, abbrechbarer Countdown
// @match        https://example.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-end
// ==/UserScript==

/*
Userscript-Einstellungen: Defaults-Objekt, Persistenz mit GM_getValue/GM_setValue, ein Tasten-Listener

Wozu:      Ein Userscript (Tampermonkey, Violentmonkey, ScriptCat) soll sich Einstellungen und Fortschritt
           merken und auf Tasten reagieren, ohne Bibliothek. localStorage taugt dafür schlecht: es gehört
           der Seite (sie kann es lesen/löschen) und gilt pro Domain. GM-Storage gehört dem Skript.
Ablauf:    1. DEFAULTS beschreibt alle Einstellungen samt Standardwert.
           2. loadConfig(): Kopie der Defaults, darüber die gespeicherten Werte – Schlüssel für Schlüssel.
           3. saveConfig(key, value): im Speicher ändern und genau diesen einen Schlüssel speichern.
           4. Fortschritt (viele kleine Einträge) liegt als EIN JSON-Text unter einem Schlüssel.
           5. Ein einziger keydown-Listener verteilt über eine Tabelle Taste -> Einstellung.
           6. Countdown mit Abbruch per Esc; Timer UND Listener werden an allen Ausgängen aufgeräumt.
Herkunft:  eigenes Projekt (privat): AniScriptV1.0.0.js (Abschnitte Settings, Watch-Progress, Skip-Hotkeys, Countdown)
Braucht:   Userscript-Manager im Browser. Demo: Playwright-Chromium mit nachgebauten GM-Funktionen.
Starten:   Im Userscript-Manager „Neues Skript“ anlegen und diese Datei einfügen; https://example.com/ öffnen.
           Tasten: X/C = Zähler vor, Alt+X/Alt+C = zurück, N = Countdown starten, Esc = Countdown abbrechen.
Geprüft:   ja, am 2026-11-16 mit Playwright-Chromium: lokale Testseite, GM_getValue/GM_setValue als Attrappe
           (Map), Tasten gedrückt, gespeicherte Werte und Aufräumen des Listeners geprüft, keine Konsolenfehler.
           Nicht in einem echten Userscript-Manager installiert.

Fallstricke:
- Jede GM_*-Funktion braucht ihre eigene `@grant`-Zeile. Fehlt sie, ist die Funktion schlicht undefined.
- Schon ein einziges @grant (außer `none`) schaltet die Sandbox ein: `window` ist dann nicht das der Seite.
- GM_setValue speichert JSON-fähige Werte; ein Objekt als JSON-Text abzulegen funktioniert in jedem Manager gleich.
- Neuere Manager bieten zusätzlich das asynchrone GM.getValue (mit Punkt, liefert ein Promise). Nicht mischen.
*/
(function () {
  "use strict";

  // ---------- Einstellungen ----------
  // Ein Objekt ist gleichzeitig Doku, Standardwert und Liste der erlaubten Schlüssel.
  const DEFAULTS = {
    autoStart: true,
    stepSmall: 15, // Taste X
    stepLarge: 60, // Taste C
    countdownSec: 5,
  };

  function loadConfig() {
    const cfg = { ...DEFAULTS };
    try {
      // Nur bekannte Schlüssel lesen: alte, inzwischen entfernte Einstellungen bleiben einfach liegen,
      // neu hinzugekommene bekommen automatisch ihren Default.
      for (const key of Object.keys(DEFAULTS)) {
        const stored = GM_getValue(key, undefined);
        // Typ prüfen: ein kaputter oder von Hand geänderter Wert soll nicht alles lahmlegen.
        if (stored !== undefined && typeof stored === typeof DEFAULTS[key]) cfg[key] = stored;
      }
    } catch {
      // GM nicht verfügbar (z. B. @grant vergessen) -> mit Defaults weiterlaufen statt abzubrechen
    }
    return cfg;
  }

  function saveConfig(key, value) {
    if (!(key in DEFAULTS)) return; // Tippfehler im Schlüssel sollen nichts Neues anlegen
    CONFIG[key] = value;
    try {
      GM_setValue(key, value); // einzeln speichern: zwei Tabs überschreiben sich nicht gegenseitig alles
    } catch {
      /* gilt dann nur bis zum Neuladen */
    }
  }

  const CONFIG = loadConfig();

  // ---------- Fortschritt: viele Einträge unter einem Schlüssel ----------
  const PROGRESS_KEY = "progress";

  function getProgress() {
    try {
      const parsed = JSON.parse(GM_getValue(PROGRESS_KEY, "{}"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {}; // kaputtes JSON: lieber leer anfangen als das Skript sterben lassen
    }
  }

  function setProgress(id, fraction) {
    // Immer frisch lesen, ändern, schreiben. Ein beim Start gelesenes Objekt wäre veraltet,
    // sobald ein zweiter Tab etwas gespeichert hat.
    const all = getProgress();
    all[id] = Math.max(all[id] ?? 0, fraction); // nie zurückfallen, wenn jemand zurückspult
    try {
      GM_setValue(PROGRESS_KEY, JSON.stringify(all));
    } catch {}
  }

  // ---------- Hotkeys: ein Listener, eine Tabelle ----------
  // Die Tabelle zeigt auf Einstellungs-Schlüssel, nicht auf feste Werte: ändert der Nutzer die
  // Schrittweite, gilt sie sofort, ohne den Listener neu zu registrieren.
  const KEYMAP = { x: "stepSmall", c: "stepLarge" };
  let position = 0;

  function onKeydown(e) {
    // Nicht auslösen, während jemand tippt. isComposing: Eingabe mit IME (z. B. Japanisch) läuft noch.
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable) || e.isComposing) return;
    if (e.ctrlKey || e.metaKey) return; // Strg+C usw. der Seite/des Browsers nicht anfassen

    // e.code statt e.key: Alt+X liefert je nach Tastaturbelegung als e.key ein Sonderzeichen ("≈"),
    // e.code bleibt "KeyX".
    const key = e.code.startsWith("Key") ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();

    if (KEYMAP[key]) {
      e.preventDefault();
      position += (e.altKey ? -1 : 1) * CONFIG[KEYMAP[key]];
      setProgress(location.pathname, Math.min(Math.max(position, 0) / 600, 1));
      render();
    } else if (key === "n") {
      startCountdown(() => {
        document.documentElement.dataset.countdown = "done";
      });
    }
  }
  window.addEventListener("keydown", onKeydown);

  // ---------- Countdown, der sich per Esc abbrechen lässt ----------
  let countdownActive = false;

  function startCountdown(onDone) {
    if (countdownActive) return; // zweimal N drücken soll keine zwei Timer starten
    countdownActive = true;
    let sec = CONFIG.countdownSec;

    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;bottom:16px;right:16px;z-index:2147483647;padding:10px 16px;background:#141423;color:#fff;font:600 14px sans-serif;border-radius:8px";
    const show = () => (box.textContent = `Weiter in ${sec}s (Esc = Abbruch)`);
    show();
    document.body.appendChild(box);

    // EINE Aufräumfunktion für beide Ausgänge (abgelaufen, abgebrochen). Vergisst man den Listener,
    // sammelt sich bei jedem Countdown einer mehr an, und Esc löst später Altes aus.
    const cleanup = () => {
      clearInterval(timer);
      document.removeEventListener("keydown", onEscape);
      box.remove();
      countdownActive = false;
    };
    // removeEventListener braucht dieselbe Funktionsreferenz -> benannte Konstante, keine anonyme Funktion.
    const onEscape = (e) => {
      if (e.key === "Escape") cleanup();
    };
    document.addEventListener("keydown", onEscape);

    const timer = setInterval(() => {
      sec--;
      if (sec <= 0) {
        cleanup();
        onDone();
      } else show();
    }, 1000);
  }

  // ---------- Mini-Anzeige mit einer Einstellung zum Umschalten ----------
  const panel = document.createElement("div");
  panel.id = "gm-settings-demo";
  panel.style.cssText = "position:fixed;top:8px;right:8px;z-index:2147483647;padding:6px 10px;background:#141423;color:#fff;font:13px sans-serif";
  const label = document.createElement("span");
  const stepInput = document.createElement("input");
  stepInput.type = "number";
  stepInput.min = "1";
  stepInput.style.width = "4em";
  stepInput.value = String(CONFIG.stepSmall);
  stepInput.addEventListener("change", () => {
    const n = Number(stepInput.value);
    if (Number.isFinite(n) && n > 0) saveConfig("stepSmall", n); // nur gültige Werte speichern
  });
  panel.append(label, " Schritt X: ", stepInput);
  document.body.appendChild(panel);

  function render() {
    label.textContent = `Position ${position}`;
  }
  render();
})();
