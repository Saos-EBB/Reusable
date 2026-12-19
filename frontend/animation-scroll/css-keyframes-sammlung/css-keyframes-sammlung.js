/*
 * Keyframes per JavaScript einfügen, Schwebe-Reihe mit versetzter Verzögerung
 *
 * Wozu:      Ein Script, das eine Animation mitbringt, soll ohne eigene CSS-Datei
 *            funktionieren (ein <script>-Tag genügt). Dafür schreibt es seine Keyframes
 *            selbst als <style> in den <head>. Dazu: Text in Buchstaben zerlegen und jeden
 *            leicht versetzt schweben lassen, und eine Klasse nur während des Haltens setzen.
 * Ablauf:    1. injectKeyframes(): <style> mit fester id anlegen, aber nur einmal.
 *            2. floatLetters(): Text in <span> je Buchstabe zerlegen, Index als --i setzen;
 *               die Verzögerung rechnet das CSS daraus.
 *            3. pulseWhileHeld(): Klasse bei pointerdown setzen, bei pointerup/-leave entfernen.
 * Herkunft:  eigenes Projekt (privat): JavaScript/SocialButton.js (raygun-pulse), JavaScript/SaosAnimation.js (saos-float)
 * Braucht:   nichts (Browser). Läuft allein; css-keyframes-sammlung.css enthält dieselben
 *            Keyframes als normale CSS-Datei, wer beides lädt, hat sie doppelt (unschädlich).
 * Starten:   in eine Seite einbinden: <script src="css-keyframes-sammlung.js"></script>, dann z. B.
 *            floatLetters(document.querySelector('h1')); pulseWhileHeld(document.querySelector('button'));
 * Geprüft:   ja, am 2026-11-15 mit Playwright (headless Chromium): Style wird genau einmal
 *            eingefügt, Buchstaben laufen mit unterschiedlichen Verzögerungen, Puls nur beim Halten.
 */
(function () {
    'use strict';

    var STYLE_ID = 'injected-keyframes';

    // Schutz gegen doppeltes Einfügen: Das Script kann zweimal eingebunden sein oder
    // die Funktion mehrfach aufgerufen werden. Ohne die id wächst der <head> bei jedem Aufruf.
    function injectKeyframes() {
        if (document.getElementById(STYLE_ID)) return;
        var style = document.createElement('style');
        style.id = STYLE_ID;
        // Klassennamen mit Präfix (kf-), damit injizierte Regeln nichts von der Seite treffen.
        style.textContent =
            '@keyframes kf-float{' +
            '0%,100%{transform:translateY(0) rotate(0deg)}' +
            '30%{transform:translateY(-10px) rotate(1.5deg)}' +
            '65%{transform:translateY(-5px) rotate(-1deg)}}' +
            '@keyframes kf-glow{' +
            '0%,100%{filter:none}' +
            '50%{filter:drop-shadow(0 0 16px mediumpurple) brightness(1.5)}}' +
            // inline-block: transform wirkt nicht auf reine Inline-Elemente.
            // Negative Verzögerung = sofort starten, aber mitten im Ablauf.
            '.kf-float{display:inline-block;animation:kf-float 3s ease-in-out infinite;' +
            'animation-delay:calc(var(--i,0) * -0.35s)}' +
            '.kf-glow{animation:kf-glow .38s ease-in-out infinite}' +
            '@media (prefers-reduced-motion:reduce){.kf-float,.kf-glow{animation:none}}';
        document.head.appendChild(style);
    }

    // Zerlegt den Text eines Elements in einzelne schwebende Buchstaben.
    function floatLetters(element) {
        injectKeyframes();
        var text = element.textContent;
        element.textContent = '';
        // Für Screenreader bleibt der ganze Text als Label erhalten; die einzelnen
        // Buchstaben würden sonst einzeln vorgelesen.
        element.setAttribute('aria-label', text);
        Array.from(text).forEach(function (char, index) {
            var span = document.createElement('span');
            span.className = 'kf-float';
            span.setAttribute('aria-hidden', 'true');
            // Leerzeichen in inline-block fallen sonst auf Breite 0 zusammen.
            span.textContent = char === ' ' ? ' ' : char;
            span.style.setProperty('--i', String(index));
            element.appendChild(span);
        });
    }

    // Leucht-Puls, solange gedrückt gehalten wird.
    function pulseWhileHeld(element) {
        injectKeyframes();
        function stop() { element.classList.remove('kf-glow'); }
        element.addEventListener('pointerdown', function () { element.classList.add('kf-glow'); });
        element.addEventListener('pointerup', stop);
        // Ohne diese beiden bleibt der Puls hängen, wenn der Zeiger beim Loslassen
        // nicht mehr über dem Element ist oder das System die Geste abbricht.
        element.addEventListener('pointerleave', stop);
        element.addEventListener('pointercancel', stop);
    }

    window.injectKeyframes = injectKeyframes;
    window.floatLetters = floatLetters;
    window.pulseWhileHeld = pulseWhileHeld;
})();
