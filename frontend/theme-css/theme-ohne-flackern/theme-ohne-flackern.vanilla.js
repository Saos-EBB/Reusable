/*
  Dark/Light ohne Aufblitzen, Variante Vanilla: Umschalter und themechange-Event für Canvas-Module

  Wozu:      Der Umschalter setzt data-theme, merkt sich die Wahl und meldet den Wechsel als Event am
             document. Code, der Farben in JavaScript braucht (Canvas, WebGL, Diagramme), kann keine
             CSS-Variablen benutzen. Er hört auf das Event und liest seine Farben neu aus dem berechneten
             Stil. Der Umschalter kennt diese Module nicht und die Module kennen den Umschalter nicht.
  Ablauf:    1. setTheme(): Attribut setzen, speichern (try/catch), CustomEvent 'themechange' feuern.
             2. Knöpfe mit data-set-theme rufen setTheme() und bekommen aria-pressed.
             3. Modul: Farben einmal per getComputedStyle lesen und zeichnen; bei 'themechange' erneut.
             4. Module hängen über data-module am Markup; eine kleine Tabelle ordnet Name und init zu.
  Herkunft:  eigenes Projekt (privat): js/main.js, js/modules/wireframe.js (readColors), docs/architecture.md (Abschnitt Datenfluss)
  Braucht:   nichts; Seite: theme-ohne-flackern.vanilla.html (dort steht das Inline-Script, das beim Laden
             das gespeicherte Theme setzt)
  Starten:   theme-ohne-flackern.vanilla.html im Browser öffnen
  Geprüft:   ja, am 2026-11-16 mit Playwright (headless Chromium): Klick wechselt Attribut, Speicher,
             aria-pressed und die Pixelfarbe im Canvas; keine Konsolenfehler

  Im Original ist die Datei ein ES-Modul (type="module") mit dem Canvas-Code in einer eigenen Datei. Hier
  ist es ein klassisches Skript in einer Datei, damit die Seite auch per Doppelklick (file://) läuft.
*/

(function () {
  'use strict';

  var STORAGE_KEY = 'demo_theme'; // derselbe Schlüssel wie im Inline-Script der HTML-Seite
  var THEMES = ['dark', 'parchment'];
  var root = document.documentElement;

  // ---------- Umschalter ----------

  function currentTheme() {
    // Aus dem DOM lesen, nicht aus dem Speicher: das DOM ist, was gerade zu sehen ist
    return root.getAttribute('data-theme') || 'dark';
  }

  function setTheme(theme) {
    if (THEMES.indexOf(theme) === -1) return;
    root.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch (e) {
      // privater Modus / Speicher gesperrt: das Theme gilt dann nur bis zum Neuladen
    }
    // NACH dem Setzen des Attributs feuern: Hörer lesen den berechneten Stil und sollen den neuen sehen
    document.dispatchEvent(new CustomEvent('themechange', { detail: { theme: theme } }));
  }

  var buttons = document.querySelectorAll('[data-set-theme]');

  function markActive() {
    var active = currentTheme();
    buttons.forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.setTheme === active));
    });
  }

  buttons.forEach(function (button) {
    button.addEventListener('click', function () { setTheme(button.dataset.setTheme); });
  });
  // Auch die Knöpfe sind nur Hörer des Events. So stimmen sie, egal wer das Theme wechselt.
  document.addEventListener('themechange', markActive);
  markActive();

  // ---------- Ein Modul, das Farben in JavaScript braucht ----------

  function readColors() {
    // getComputedStyle liefert Custom Properties als Text, oft mit führendem Leerzeichen: trim()
    var style = getComputedStyle(root);
    return {
      background: style.getPropertyValue('--bg-surface').trim(),
      line: style.getPropertyValue('--border-color').trim(),
      accent: style.getPropertyValue('--accent').trim(),
    };
  }

  function initSwatch(element) {
    var canvas = element.querySelector('canvas');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');

    function draw() {
      // Farben pro Zeichnen lesen ist hier billig. In einer Animationsschleife liest man sie EINMAL in
      // eine Variable und erneuert die nur im themechange-Hörer (getComputedStyle pro Frame ist teuer).
      var colors = readColors();
      ctx.fillStyle = colors.background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = colors.line;
      for (var x = 20; x < canvas.width; x += 20) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
      ctx.fillStyle = colors.accent;
      ctx.beginPath();
      ctx.arc(canvas.width / 2, canvas.height / 2, 30, 0, Math.PI * 2);
      ctx.fill();
    }

    document.addEventListener('themechange', draw);
    draw();
  }

  // ---------- Module starten ----------

  var modules = { swatch: initSwatch };

  document.querySelectorAll('[data-module]').forEach(function (element) {
    var init = modules[element.dataset.module];
    if (init) init(element);
  });
})();
