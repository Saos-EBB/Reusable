/*
 * Gedrückt-halten-Auslöser (Long Press) für Maus und Touch
 *
 * Wozu:      Ein verstecktes Ziel (Easter Egg, interne Seite) soll nur erreichbar sein, wenn man ein
 *            Element einige Sekunden gedrückt hält. Ein normaler Klick tut weiterhin das Übliche.
 * Ablauf:    1. mousedown/touchstart startet einen Timer und setzt eine CSS-Klasse (Puls-Animation).
 *            2. mouseup, mouseleave, touchend, touchcancel brechen ab: Timer löschen, Klasse entfernen.
 *            3. Läuft der Timer durch, wird die Klasse entfernt und die Aktion ausgeführt.
 * Herkunft:  eigenes Projekt (privat): JavaScript/Header.js (Halten auf dem Logo), CSS/animations.css
 * Braucht:   nichts (Browser). Gehört zu gedrueckt-halten-ausloeser.html und .css.
 * Starten:   gedrueckt-halten-ausloeser.html im Browser öffnen, den Schriftzug 3 Sekunden halten.
 * Geprüft:   ja, am 2026-11-15 mit Playwright (Playwright 1.63, headless Chromium): kurz drücken löst nichts aus,
 *            Verlassen bricht ab, 3 s halten navigiert zu #secret, keine Konsolenfehler.
 */

/**
 * @param {HTMLElement} el       Element, das gehalten werden muss
 * @param {number} ms            Haltedauer in Millisekunden
 * @param {() => void} onDone    Aktion nach vollständigem Halten
 * @returns {() => void}         entfernt alle Listener wieder
 */
function attachHold(el, ms, onDone) {
  let timer = null;

  function start() {
    // Auf Touch-Geräten folgt nach touchstart oft noch ein nachgebautes mousedown.
    // Ohne diese Sperre würde ein zweiter Timer laufen, den niemand mehr abbricht.
    if (timer !== null) return;
    el.classList.add('is-holding');
    timer = setTimeout(() => {
      timer = null;
      el.classList.remove('is-holding');
      onDone();
    }, ms);
  }

  function cancel() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    el.classList.remove('is-holding');
  }

  // Fallstrick: Wer nur mouseup abfängt, hat einen Dauerläufer, sobald der Zeiger bei gedrückter
  // Taste das Element verlässt (mouseup landet dann woanders). Dasselbe gilt für touchcancel,
  // das der Browser schickt, wenn er die Geste übernimmt (Scrollen, Anruf, Systemdialog).
  const listeners = [
    ['mousedown', start],
    ['mouseup', cancel],
    ['mouseleave', cancel],
    // passive: wir rufen kein preventDefault auf, der Browser darf sofort scrollen.
    ['touchstart', start, { passive: true }],
    ['touchend', cancel],
    ['touchcancel', cancel],
  ];
  for (const [type, fn, options] of listeners) el.addEventListener(type, fn, options);

  // Langes Drücken öffnet auf Touch-Geräten sonst das Kontextmenü („Link kopieren“).
  const noMenu = (event) => event.preventDefault();
  el.addEventListener('contextmenu', noMenu);

  return () => {
    cancel();
    for (const [type, fn, options] of listeners) el.removeEventListener(type, fn, options);
    el.removeEventListener('contextmenu', noMenu);
  };
}

// Demo-Verdrahtung: jedes Element mit data-hold-target wird zum Auslöser.
document.querySelectorAll('[data-hold-target]').forEach((el) => {
  const ms = Number(el.dataset.holdMs) || 3000;
  attachHold(el, ms, () => {
    window.location.href = el.dataset.holdTarget;
  });
});
