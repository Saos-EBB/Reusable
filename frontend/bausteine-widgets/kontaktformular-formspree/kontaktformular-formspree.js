/*
 * Kontaktformular: Budget-Buttons, mitwachsende Textarea, Select-Farbe
 *
 * Wozu:      Drei kleine Komfortfunktionen für ein Formular, das der Browser selbst absendet:
 *            Auswahl-Buttons statt Radio-Feldern, eine Textarea, die mit dem Inhalt wächst,
 *            und ein Select, das erst nach der Auswahl wie ein ausgefülltes Feld aussieht.
 * Ablauf:    1. Klick auf einen Budget-Button: alle abwählen, diesen markieren, Wert ins versteckte Input.
 *            2. input-Ereignis der Textarea: Höhe auf 'auto', dann auf scrollHeight, gedeckelt bei 15 Zeilen.
 *            3. change-Ereignis des Selects: Klasse setzen, die die Platzhalterfarbe ablöst.
 * Herkunft:  eigenes Projekt (privat): JavaScript/Form.js
 * Braucht:   nichts (Browser). Gehört zu kontaktformular-formspree.html und .css.
 * Starten:   kontaktformular-formspree.html im Browser öffnen.
 * Geprüft:   ja, am 2026-11-15 mit Playwright 1.63 (headless Chromium), siehe .html.
 */

const MAX_LINES = 15;

const form = document.querySelector('.contact-form');
if (form) {
  setupBudgetButtons(form);
  setupAutosize(form.querySelector('textarea'));
  setupSelectColor(form.querySelector('select[name="reference"]'));
}

function setupBudgetButtons(root) {
  const buttons = root.querySelectorAll('.budget-btn');
  const hidden = root.querySelector('#budget-input');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      buttons.forEach((b) => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      hidden.value = btn.dataset.value;
    });
  });
}

function setupAutosize(textarea) {
  if (!textarea) return;
  const resize = () => {
    // Erst zurücksetzen: scrollHeight ist nie kleiner als die aktuelle Höhe. Ohne 'auto' wächst
    // das Feld zwar, schrumpft aber beim Löschen von Text nie wieder.
    textarea.style.height = 'auto';
    const style = getComputedStyle(textarea);
    // line-height muss in der CSS als Zahl mit Einheit berechenbar sein. Bei 'normal' liefert
    // parseFloat NaN, dann als Näherung 1.2 × Schriftgröße nehmen.
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    const maxHeight = lineHeight * MAX_LINES;
    textarea.style.height = Math.min(textarea.scrollHeight, maxHeight) + 'px';
    // Unter dem Deckel keine Scrollleiste zeigen, darüber schon, sonst ist der Rest unerreichbar.
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
  };
  textarea.addEventListener('input', resize);
  resize(); // auch für vom Browser wiederhergestellten Text nach „Zurück“
}

function setupSelectColor(select) {
  if (!select) return;
  // Ein Select kennt kein ::placeholder. Darum ist es in der CSS blass und bekommt erst nach der
  // ersten Auswahl die normale Textfarbe. Klasse statt style.color, damit die Farbe in der CSS bleibt.
  select.addEventListener('change', () => select.classList.add('has-value'));
}
