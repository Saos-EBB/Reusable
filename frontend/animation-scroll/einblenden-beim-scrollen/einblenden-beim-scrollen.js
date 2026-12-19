/*
 * Einblenden beim Scrollen mit IntersectionObserver (einmalig, dann unobserve)
 *
 * Wozu:      Elemente einblenden, sobald sie in den Blick kommen. Der IntersectionObserver
 *            meldet das selbst; ein Scroll-Handler mit getBoundingClientRect() pro Element
 *            wäre teurer und fehleranfälliger.
 * Ablauf:    1. Einen Observer anlegen (Schwelle und Rand siehe unten).
 *            2. Alle `.reveal`-Elemente beobachten.
 *            3. Meldet der Observer ein Element als sichtbar: Klasse setzen, Beobachtung beenden.
 * Herkunft:  eigenes Projekt (privat): HTML/onepager.html; eigenes Projekt (privat): src/ui.ts
 * Braucht:   nichts (Browser).
 * Starten:   einblenden-beim-scrollen.html öffnen (bindet diese Datei ein).
 * Geprüft:   ja, am 2026-11-15 mit Playwright (headless Chromium) über einblenden-beim-scrollen.html.
 */
(function () {
    'use strict';

    var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            // Der Callback feuert auch einmal direkt nach observe(), mit dem aktuellen Zustand.
            // Deshalb hier prüfen statt blind die Klasse zu setzen.
            if (!entry.isIntersecting) return;
            entry.target.classList.add('is-visible');
            // Einmal eingeblendet bleibt eingeblendet: nicht weiter beobachten.
            // Spart Arbeit und verhindert, dass Inhalt beim Zurückscrollen wieder verschwindet.
            observer.unobserve(entry.target);
        });
    }, {
        // 12 % des Elements müssen im Bild sein. Vorsicht bei Elementen, die höher sind als
        // der Bildschirm: Eine hohe Schwelle (z. B. 0.9) erreichen sie nie.
        threshold: 0.12,
        // Unterer Rand des Beobachtungsfensters 8 % nach oben gezogen: Das Element muss
        // ein Stück im Bild sein, nicht nur die Unterkante berühren.
        rootMargin: '0px 0px -8% 0px'
    });

    document.querySelectorAll('.reveal').forEach(function (element) {
        observer.observe(element);
    });
})();
