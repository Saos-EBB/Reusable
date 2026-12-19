/*
 * Mehrstufige Animations-Sequenz mit Abbruch-Token (Laden, dann Schuss pro Icon)
 *
 * Wozu:      Ein Klick startet eine Kette aus Timeouts und requestAnimationFrame-Schleifen
 *            (aufladen, dann pro Icon: zielen, Strahl zeichnen, Icon fliegt los). Ein zweiter
 *            Klick mittendrin muss ALLES sofort stoppen, auch die Schritte, die noch in
 *            Timern warten. Timer-IDs einzeln einzusammeln wird schnell unübersichtlich;
 *            ein Abbruch-Token löst das mit einem einzigen Vergleich.
 * Ablauf:    1. open() erzeugt ein frisches Objekt `{}` als Token und merkt es in `cancelToken`.
 *            2. Jeder spätere Schritt (nach sleep, in jedem rAF-Frame) bekommt das Token mit
 *               und prüft zuerst `cancelToken !== token`. Ungleich heißt: überholt, aufhören.
 *            3. close() ersetzt `cancelToken` durch ein neues `{}`. Damit sind alle laufenden
 *               Ketten auf einen Schlag ungültig, ohne dass close() sie kennen muss.
 *            4. close() räumt den sichtbaren Zustand selbst auf (Icons zurück, Canvas leer).
 * Herkunft:  eigenes Projekt (privat): JavaScript/SocialButton.js (TS-Port: eigenes Projekt (privat): src/raygun/raygun.ts)
 * Braucht:   nichts (Browser).
 * Starten:   in eine beliebige HTML-Seite einbinden: <script src="animations-sequenz-abbruch-token.js"></script>
 *            Die Datei baut Knopf, Icons und Canvas selbst und hängt sie an <body>.
 * Geprüft:   ja, am 2026-11-15 mit Playwright (headless Chromium): Klick, alle Icons fliegen;
 *            zweiter Klick mitten in der Sequenz, danach bewegt sich nichts mehr.
 */
(function () {
    'use strict';

    var CHARGE_MS = 600;      // Aufladen vor dem ersten Schuss
    var SHOT_DELAY_MS = 300;  // Pause zwischen zwei Schüssen
    var BEAM_FADE_MS = 120;   // so lange verblasst ein Strahl
    var ICON_SIZE = 40;
    var RADIUS = 160;         // Abstand der Icons vom Knopf

    /* ── Aufbau: Knopf, Icons, Canvas ───────────────────────────────── */
    var button = document.createElement('button');
    button.id = 'shotButton';
    button.textContent = '➤';
    button.style.cssText = 'position:fixed;left:24px;bottom:24px;width:56px;height:56px;' +
        'border-radius:50%;border:0;background:#222;color:#fff;font-size:24px;cursor:pointer;z-index:3';
    document.body.appendChild(button);

    var icons = ['A', 'B', 'C', 'D'].map(function (label) {
        var el = document.createElement('a');
        el.className = 'shot-icon';
        el.textContent = label;
        el.style.cssText = 'position:fixed;width:' + ICON_SIZE + 'px;height:' + ICON_SIZE + 'px;' +
            'border-radius:50%;background:mediumpurple;color:#fff;display:grid;place-items:center;z-index:2';
        document.body.appendChild(el);
        return el;
    });

    // Der Strahl wird auf ein Canvas über dem ganzen Fenster gemalt.
    // Fallstrick: ohne pointer-events:none schluckt das Canvas jeden Klick und der Knopf
    // darunter wirkt tot. (Im Original war genau das einer der Gründe für „Knopf nicht klickbar".)
    var canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:1';
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');

    function fitCanvas() {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    }
    fitCanvas();
    window.addEventListener('resize', fitCanvas);

    /* ── Zustand ────────────────────────────────────────────────────── */
    var isOpen = false;
    var cancelToken = null;   // Identität zählt, nicht Inhalt: `{} !== {}`

    function sleep(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    function buttonCenter() {
        var r = button.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    // Ziele auf einem Viertelkreis rechts oberhalb des Knopfs.
    function targetPositions(count) {
        var c = buttonCenter();
        var list = [];
        for (var i = 0; i < count; i++) {
            var angle = (Math.PI / 2) * (i / (count - 1));   // 0 (rechts) bis 90 Grad (oben)
            list.push({
                left: c.x + Math.cos(angle) * RADIUS - ICON_SIZE / 2,
                top: c.y - Math.sin(angle) * RADIUS - ICON_SIZE / 2
            });
        }
        return list;
    }

    // Alle Icons unsichtbar auf den Knopf setzen. `transition: none`, damit das Zurücksetzen
    // nicht selbst animiert wird. Die Icons liegen dann genau über dem Knopf: Der Knopf hat
    // deshalb den höheren z-index, sonst fängt ein unsichtbares Icon seine Klicks ab.
    function snapIconsToButton() {
        var c = buttonCenter();
        icons.forEach(function (icon) {
            icon.style.transition = 'none';
            icon.style.left = (c.x - ICON_SIZE / 2) + 'px';
            icon.style.top = (c.y - ICON_SIZE / 2) + 'px';
            icon.style.opacity = '0';
        });
    }

    /* ── Ein Strahl: eigene rAF-Schleife, die sich am Token selbst beendet ── */
    function fireBeam(targetX, targetY, token) {
        var from = buttonCenter();
        var startedAt = performance.now();

        function frame(now) {
            if (cancelToken !== token) return;   // abgebrochen: nichts mehr malen, keinen Frame mehr anfordern
            var t = Math.min((now - startedAt) / BEAM_FADE_MS, 1);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.beginPath();
            ctx.moveTo(from.x, from.y);
            ctx.lineTo(targetX, targetY);
            ctx.strokeStyle = 'rgba(190, 70, 255, ' + (1 - t) + ')';
            ctx.lineWidth = 6;
            ctx.lineCap = 'round';
            ctx.stroke();
            if (t < 1) requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    }

    /* ── Öffnen: aufladen, dann ein Schuss nach dem anderen ─────────── */
    function open() {
        isOpen = true;
        var token = {};
        cancelToken = token;

        snapIconsToButton();
        button.classList.add('charging');
        var positions = targetPositions(icons.length);

        sleep(CHARGE_MS).then(function () {
            if (cancelToken !== token) return;   // während des Aufladens geschlossen
            button.classList.remove('charging');
            fireNext(0);
        });

        function fireNext(i) {
            if (cancelToken !== token) return;
            if (i >= icons.length) return;       // fertig

            var pos = positions[i];
            var targetX = pos.left + ICON_SIZE / 2;
            var targetY = pos.top + ICON_SIZE / 2;

            // Knopf zum Ziel drehen. atan2(dy, dx) liefert den Winkel in allen vier Quadranten,
            // atan(dy/dx) würde links/rechts verwechseln und bei dx = 0 scheitern.
            var c = buttonCenter();
            var angle = Math.atan2(targetY - c.y, targetX - c.x) * 180 / Math.PI;
            button.style.transform = 'rotate(' + angle + 'deg)';

            fireBeam(targetX, targetY, token);

            // Icon fliegt vom Knopf zum Ziel. Reihenfolge ist wichtig:
            // 1. ohne Transition an den Start setzen,
            // 2. Layout erzwingen (getBoundingClientRect), damit der Browser den Startwert übernimmt,
            // 3. erst dann die Transition setzen und das Ziel schreiben.
            // Ohne Schritt 2 fasst der Browser beide Schreibvorgänge zusammen und es animiert nichts.
            var icon = icons[i];
            icon.style.transition = 'none';
            icon.style.left = (c.x - ICON_SIZE / 2) + 'px';
            icon.style.top = (c.y - ICON_SIZE / 2) + 'px';
            icon.style.opacity = '1';
            icon.getBoundingClientRect();
            icon.style.transition = 'left 150ms ease-out, top 150ms ease-out';
            icon.style.left = pos.left + 'px';
            icon.style.top = pos.top + 'px';

            sleep(SHOT_DELAY_MS).then(function () { fireNext(i + 1); });
        }
    }

    /* ── Schließen: Token ersetzen, sichtbaren Zustand aufräumen ────── */
    function close() {
        isOpen = false;
        cancelToken = {};   // macht jede wartende then()-Stufe und jede rAF-Schleife ungültig
        button.classList.remove('charging');
        button.style.transform = '';
        snapIconsToButton();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    // Öffnen und Schließen hängen nicht an Nebensachen (Ton o. Ä.). Im Original blockierte
    // ein hängendes AudioContext.resume() die Kette; Nebeneffekte gehören in try/catch
    // und dürfen den Klick nie aufhalten.
    button.addEventListener('click', function () {
        if (isOpen) close(); else open();
    });

    snapIconsToButton();
})();
