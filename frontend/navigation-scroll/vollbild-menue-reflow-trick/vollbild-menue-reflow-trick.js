/*
 * Vollbild-Menü per Button ein-/ausblenden, mit erzwungenem Reflow für die Start-Transition
 *
 * Wozu:      Ein Menü, das geschlossen wirklich weg ist (`hidden`, also display: none: nicht
 *            fokussierbar, nicht klickbar), soll beim Öffnen trotzdem weich hereingleiten. Das Problem:
 *            Wer `hidden` entfernt und im selben Atemzug die Klasse `open` setzt, sieht KEINE
 *            Transition. Der Browser berechnet Styles erst am Ende des Skripts, kennt also nur den
 *            Endzustand und hat nichts, wovon er animieren könnte.
 * Ablauf:    Öffnen:
 *            1. `hidden` entfernen (Element existiert jetzt mit dem Ausgangs-Style: durchsichtig, verschoben).
 *            2. Einen Layout-Wert LESEN (getBoundingClientRect). Das zwingt den Browser, den
 *               Ausgangszustand jetzt zu berechnen (Reflow).
 *            3. Klasse `open` setzen: jetzt gibt es Start und Ziel, die Transition läuft.
 *            Schließen:
 *            4. `open` weg, `closing` dran: eigene, schnellere Kurve für den Rückweg.
 *            5. Nach `transitionend` des letzten Eintrags `hidden` wieder setzen.
 * Herkunft:  eigenes Projekt (privat): JavaScript/SaosButton.js, CSS/animations.css (#saosBtn.open, .nav-item)
 * Braucht:   nichts. Gehört zu vollbild-menue-reflow-trick.html und .css.
 * Starten:   vollbild-menue-reflow-trick.html im Browser öffnen (kein Server nötig).
 * Geprüft:   ja, am 2026-11-15 mit Playwright 1.63 (headless Chromium, 390x844 und 1280x800): 80 ms nach
 *            dem Klick liegt die Deckkraft des ersten Eintrags zwischen 0 und 1 (Transition läuft
 *            wirklich), danach bei 1; Esc schließt, das Menü ist danach `hidden`, der Fokus liegt
 *            wieder auf dem Knopf; schnelles Auf-Zu-Auf endet offen; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Der Lesezugriff ist Absicht. Linter oder Kollegen löschen die „nutzlose“ Zeile gern.
 *  - Jeder Lesezugriff auf Layout kostet einen Reflow. Einmal pro Öffnen ist egal, in einer
 *    Schleife über hunderte Elemente nicht.
 *  - Im Original sind die Einträge nie display: none, nur durchsichtig. Dort bringt der Reflow nichts,
 *    und die unsichtbaren Links bleiben per Tab erreichbar. Hier ist beides behoben.
 *  - `transitionend` feuert pro Eigenschaft und blubbert von Kindern hoch: darum auf Element und
 *    Eigenschaft prüfen. Bei „Bewegung reduzieren“ gibt es keine Transition und kein Ereignis,
 *    deshalb der direkte Weg über matchMedia.
 */

const button = document.getElementById('menuButton');
const menu = document.getElementById('menu');
const items = Array.from(menu.querySelectorAll('.menu-item'));
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let isOpen = false;

function openMenu() {
  isOpen = true;
  menu.hidden = false;
  for (const item of items) {
    item.classList.remove('closing');
    item.getBoundingClientRect(); // Reflow erzwingen: Ausgangszustand festschreiben, sonst keine Transition
    item.classList.add('open');
  }
  button.classList.add('open');
  button.setAttribute('aria-expanded', 'true');
}

function closeMenu() {
  isOpen = false;
  for (const item of items) {
    item.classList.remove('open');
    item.classList.add('closing');
  }
  button.classList.remove('open');
  button.setAttribute('aria-expanded', 'false');
  if (reducedMotion.matches) menu.hidden = true; // keine Transition, also auch kein transitionend
}

// Erst nach dem Ausblenden wirklich verstecken. Der letzte Eintrag ist wegen der Staffelung zuletzt fertig.
items.at(-1).addEventListener('transitionend', (event) => {
  if (event.target !== event.currentTarget || event.propertyName !== 'opacity') return;
  // isOpen prüfen: wurde während des Ausblendens wieder geöffnet, darf das alte Ereignis nichts verstecken.
  if (!isOpen) menu.hidden = true;
});

button.addEventListener('click', () => (isOpen ? closeMenu() : openMenu()));

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && isOpen) {
    closeMenu();
    button.focus(); // der Fokus lag evtl. auf einem Link, der gleich verschwindet
  }
});

// Ein Klick auf einen Eintrag (Sprung zu einem Anker auf derselben Seite) schließt das Menü.
menu.addEventListener('click', (event) => {
  if (event.target.closest('a')) closeMenu();
});
