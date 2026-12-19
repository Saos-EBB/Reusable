/*
 * „Mail kopieren“-Button mit Rückmeldung (Vanilla-JS)
 *
 * Wozu:      Ein mailto:-Link öffnet bei vielen Leuten ein nie eingerichtetes Mailprogramm. Ein Button,
 *            der die Adresse in die Zwischenablage legt und das kurz bestätigt, funktioniert immer.
 * Ablauf:    1. Ausgangsbeschriftung einmal merken.
 *            2. Klick: navigator.clipboard.writeText(text).
 *            3. Erfolg: Beschriftung auf „Kopiert“, nach 2 Sekunden zurück auf die gemerkte.
 *            4. Fehler oder keine Clipboard-API: die Adresse im Dokument markieren, Hinweis „Strg+C“.
 * Herkunft:  eigenes Projekt (privat): js/main.js (setupCopyButton); eigenes Projekt (privat): src/ui.ts (Rückfall auf Markieren)
 * Braucht:   nichts (Browser). Erwartet im HTML z. B.:
 *              <span id="mail">name@example.com</span>
 *              <button data-copy-from="#mail">Adresse kopieren</button>
 * Starten:   per <script src="mail-kopieren-button.js"></script> am Ende der Seite einbinden.
 * Geprüft:   ja, am 2026-11-15 mit Playwright 1.63 (headless Chromium) über http://localhost: Klick
 *            legt die Adresse in die Zwischenablage, Beschriftung wechselt und springt nach 2 s zurück;
 *            mit verweigerter Berechtigung wird stattdessen der Text markiert.
 */

const FEEDBACK_MS = 2000;

/**
 * @param {HTMLButtonElement} button
 * @param {HTMLElement} source   Element, dessen Text kopiert wird (und im Notfall markiert)
 */
function setupCopyButton(button, source) {
  // Die alte Beschriftung einmal beim Einrichten merken, nicht erst im Klick: Wer zweimal schnell
  // klickt, würde sonst „Kopiert“ als Ausgangstext speichern und es bliebe für immer stehen.
  const defaultLabel = button.textContent;
  let resetTimer = null;

  function flash(message) {
    button.textContent = message;
    clearTimeout(resetTimer); // ein zweiter Klick verlängert, statt dass der erste Timer früh zurücksetzt
    resetTimer = setTimeout(() => {
      button.textContent = defaultLabel;
    }, FEEDBACK_MS);
  }

  function selectSource() {
    const range = document.createRange();
    range.selectNodeContents(source);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    flash('Markiert, Strg+C');
  }

  button.addEventListener('click', () => {
    // Fallstricke der Clipboard-API:
    // - gibt es nur in sicherem Kontext (https oder localhost); über http ist navigator.clipboard undefined.
    // - writeText braucht eine Nutzergeste, also direkt im Klick-Handler aufrufen, nicht nach einem await/Timeout.
    // - das Promise kann abgelehnt werden (Berechtigung, Seite im iframe). Das Original (cv) hatte kein
    //   catch: der Klick tat dann scheinbar nichts.
    if (!navigator.clipboard) {
      selectSource();
      return;
    }
    navigator.clipboard.writeText(source.textContent.trim()).then(() => flash('Kopiert ✓'), selectSource);
  });
}

// Verdrahtung: jeder Button mit data-copy-from="<Selektor>".
document.querySelectorAll('button[data-copy-from]').forEach((button) => {
  const source = document.querySelector(button.dataset.copyFrom);
  if (source) setupCopyButton(button, source);
});
