/*
 * Tastenanschläge als Impuls: Element dreht sich mit Schwung und Reibung
 *
 * Wozu:      Das kleinste Muster für „Impuls + Dämpfung": Ein Ereignis addiert
 *            Geschwindigkeit, eine Schleife bremst sie pro Frame ab und wendet sie an.
 *            Dasselbe Schema trägt Schwungscrollen, Nachlaufen beim Ziehen, Wackeln.
 * Ablauf:    1. Jeder Tastendruck in einem Formularfeld: velocity += Stoß.
 *            2. Pro Frame: velocity *= Reibung, rotation += velocity, transform schreiben.
 *            3. Ist die Geschwindigkeit unter einer Schwelle, hält die Schleife an.
 *            4. Der nächste Tastendruck startet sie wieder.
 * Herkunft:  eigenes Projekt (privat): JavaScript/ContactVideo.js
 * Braucht:   nichts (Browser).
 * Starten:   tippen-treibt-animation.html öffnen (bindet diese Datei ein).
 * Geprüft:   ja, am 2026-11-15 mit Playwright (headless Chromium) über tippen-treibt-animation.html.
 *
 * Gegenüber dem Original geändert:
 * - Dort lief requestAnimationFrame für immer weiter und übersprang nur das Schreiben.
 *   Hier hält die Schleife in Ruhe wirklich an (kein Frame-Callback, solange nichts passiert).
 * - Die Reibung galt dort pro Frame. Auf einem 120-Hz-Bildschirm bremst das doppelt so schnell
 *   wie auf 60 Hz. Hier wird sie auf die vergangene Zeit umgerechnet.
 */
(function () {
    'use strict';

    var target = document.getElementById('spinner');
    var inputs = document.querySelectorAll('form input, form textarea, form select');
    if (!target) return;

    var FRICTION = 0.80;        // Anteil der Geschwindigkeit, der nach 1/60 s übrig ist
    var PUSH = -0.32;           // Grad pro Frame (bei 60 Hz), die ein Tastendruck dazugibt; negativ = links herum
    var MIN_VELOCITY = 0.001;   // darunter gilt: steht

    var rotation = 0;           // Grad
    var velocity = 0;           // Grad pro 1/60 s
    var running = false;
    var lastTime = 0;

    function frame(now) {
        // Vergangene Zeit in "60-Hz-Frames". Nach oben begrenzt: War der Tab im Hintergrund,
        // käme sonst ein einziger riesiger Schritt.
        var steps = Math.min((now - lastTime) / (1000 / 60), 4);
        lastTime = now;

        // Reibung hoch Schrittzahl: zwei halbe Schritte bremsen genauso wie ein ganzer.
        velocity *= Math.pow(FRICTION, steps);
        rotation += velocity * steps;
        target.style.transform = 'rotate(' + rotation + 'deg)';

        // Schwelle statt `=== 0`: Multiplizieren mit 0.8 erreicht die Null nie exakt,
        // die Schleife würde ewig unsichtbar kleine Werte schreiben.
        if (Math.abs(velocity) > MIN_VELOCITY) {
            requestAnimationFrame(frame);
        } else {
            velocity = 0;
            running = false;
        }
    }

    function push() {
        velocity += PUSH;   // addieren, nicht setzen: schnelles Tippen schaukelt sich auf
        if (running) return;
        running = true;
        lastTime = performance.now();
        requestAnimationFrame(frame);
    }

    inputs.forEach(function (input) {
        // keydown feuert auch bei gehaltener Taste wiederholt; das ist hier gewollt.
        input.addEventListener('keydown', push);
    });

    // Nur für die Prüfung und zum Ausprobieren in der Konsole.
    window.spinState = function () { return { rotation: rotation, velocity: velocity, running: running }; };
})();
