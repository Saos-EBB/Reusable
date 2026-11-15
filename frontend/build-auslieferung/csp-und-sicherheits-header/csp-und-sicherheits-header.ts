/*
 * Content-Security-Policy und Sicherheits-Header in Next.js: „nichts von Dritten“ technisch absichern
 *
 * Wozu:      Die Datenschutzerklärung verspricht, dass die Seite nichts von fremden Servern lädt. So ein
 *            Versprechen bricht leise: jemand bindet eine Webfont oder ein Widget ein und niemand merkt
 *            es (im Original geschah genau das mit Google Fonts). Die CSP macht daraus eine Regel, die
 *            der Browser durchsetzt: Was nicht erlaubt ist, wird nicht geladen und steht als Fehler in
 *            der Konsole. Sie ist hier also ein Datenschutz-Werkzeug, nicht nur Schutz vor XSS.
 * Ablauf:    1. Die Richtlinie als Liste von Direktiven schreiben, jede Ausnahme mit Begründung.
 *            2. Alles beginnt bei default-src 'self'; nur was nötig ist, wird einzeln gelockert.
 *            3. Zusammen mit Referrer-Policy, nosniff und Permissions-Policy über headers() an alle
 *               Pfade hängen.
 *            4. 'unsafe-eval' nur im Entwicklungsmodus zulassen.
 * Herkunft:  monorepo/frontend/b2b-cv: next.config.ts
 * Braucht:   next 16 (geprüft mit 16.4.6), react 19.
 * Starten:   Als `next.config.ts` in die Wurzel des Next-Projekts legen, dann `npx next build && npx next start`.
 *            Prüfen: `curl -sI http://localhost:3000/ | grep -i content-security-policy`
 * Geprüft:   ja, am 2026-11-15: als next.config.ts in einer Mini-App mit `next build` + `next start`
 *            (Next 16.4.6); mit Playwright 1.63 (headless Chromium): Header auf / und Unterseite vorhanden,
 *            Seite hydriert (Klick-Zähler läuft), Bild von example.com wird blockiert, fetch nach
 *            example.com wird blockiert; mit `next dev` läuft die Seite ebenfalls; `tsc --noEmit --strict`.
 */
import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

const csp = [
  // Auffangregel für alles, was unten nicht eigens genannt ist. Neue Ressourcenarten sind damit
  // automatisch auf die eigene Herkunft beschränkt.
  "default-src 'self'",

  // data: für kleine eingebettete Bilder (Platzhalter, Icons im CSS). Keine fremden Bildserver.
  "img-src 'self' data:",

  // Schriften liegen im Projekt (next/font lädt sie zur Bauzeit herunter). Kein Schriften-CDN.
  "font-src 'self'",

  // 'unsafe-inline' bei Styles: React/Next geben style-Attribute und <style>-Blöcke inline aus.
  // Das erlaubt nur Inline-CSS, weiterhin keine fremden Stylesheets.
  "style-src 'self' 'unsafe-inline'",

  // 'unsafe-inline' bei Skripten: Next schreibt seine Hydrationsdaten in Inline-Skripte. Ohne die
  // Erlaubnis wird die Seite zwar angezeigt, ist aber tot (keine Klicks, kein Zustand).
  // Der saubere Weg wären Nonces über eine Middleware. Dann wird aber jede Seite pro Anfrage
  // gerendert; für eine Seite aus vorgerendertem HTML ein schlechter Tausch. Vertretbar ist
  // 'unsafe-inline' nur, wenn die Seite keine fremden Inhalte und keine Nutzereingaben ausgibt.
  // 'unsafe-eval' braucht nur der Entwicklungsserver (Fast Refresh); in Produktion bleibt es weg.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  // Falls die Seite WebAssembly ausführt (im Original ein Emulator): zusätzlich 'wasm-unsafe-eval'.
  // Das erlaubt nur das Übersetzen von WebAssembly, nicht eval().

  // fetch/XHR/WebSocket nur zur eigenen Herkunft. Hier fallen eingeschleuste Analyse-Skripte auf.
  // Im Entwicklungsmodus braucht Next eine WebSocket-Verbindung für Fast Refresh.
  `connect-src 'self'${isDev ? ' ws:' : ''}`,

  // Web Worker nur aus eigenen Dateien. Startet eine Bibliothek Worker aus Blobs: `worker-src 'self' blob:`.
  "worker-src 'self'",
  "media-src 'self'",

  // Keine eingebetteten fremden Seiten (YouTube, Karten), keine Plugins.
  "frame-src 'none'",
  "object-src 'none'",

  // Diese Seite darf selbst nirgends eingebettet werden (Schutz vor Clickjacking).
  // Achtung: frame-ancestors wirkt nur als HTTP-Header, nicht in <meta http-equiv>.
  "frame-ancestors 'none'",

  // Ein eingeschleustes <base href> könnte alle relativen Links und Skripte umleiten.
  "base-uri 'self'",

  // Formulare dürfen nirgendwohin senden. Hat die Seite ein eigenes Formular: 'self'.
  // form-action fällt NICHT auf default-src zurück, muss also immer selbst gesetzt werden
  // (ebenso base-uri und frame-ancestors).
  "form-action 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  // Fremde Seiten erfahren bei einem Klick nur die Herkunft (https://example.com), nicht den Pfad.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Der Browser soll den Content-Type nicht erraten (hochgeladene Datei wird sonst evtl. als Skript gelesen).
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Gerätefunktionen pauschal abschalten, auch für eingebettete Inhalte. Das Original führte noch
  // `interest-cohort=()` auf; das Merkmal gibt es nicht mehr und Chrome meldet es als unbekannt.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  async headers() {
    // '/:path*' trifft auch die Startseite und alle statischen Dateien.
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;

/*
 * Vorgehen beim Einführen:
 * - Erst als `Content-Security-Policy-Report-Only` ausliefern: der Browser meldet Verstöße in der
 *   Konsole, blockiert aber nichts. Seite durchklicken, dann scharf schalten.
 * - Nach jeder neuen Abhängigkeit die Konsole auf „Refused to load …“ prüfen. Genau diese Meldung
 *   ist der Zweck der Sache.
 * - Bei rein statischem Export (`output: 'export'`) greift headers() nicht; dann setzt der Webserver
 *   die Header (siehe csp-und-sicherheits-header.conf).
 */
