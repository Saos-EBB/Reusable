/*
 * Content-Security-Policy und Sicherheits-Header in Next.js: „nichts von Dritten“ technisch absichern
 *
 * Wozu:      Die Datenschutzerklärung verspricht, dass die Seite nichts von fremden Servern lädt. So ein
 *            Versprechen bricht leise: jemand bindet eine Webfont oder ein Widget ein und niemand merkt
 *            es (im Original geschah genau das mit Google Fonts). Die CSP macht daraus eine Regel, die
 *            der Browser durchsetzt: Was nicht erlaubt ist, wird nicht geladen und steht als Fehler in
 *            der Konsole. Dazu schützt sie vor XSS, aber nur mit Nonce (Variante A).
 * Ablauf:    1. Die Richtlinie als Liste von Direktiven schreiben, jede Ausnahme mit Begründung.
 *            2. Alles beginnt bei default-src 'self'; nur was nötig ist, wird einzeln gelockert.
 *            3. Variante A (Standard, Pflicht bei Logins, Nutzerinhalten, allem Dynamischen): proxy()
 *               erzeugt pro Anfrage einen Nonce, script-src 'nonce-…' 'strict-dynamic'. Eingeschleustes
 *               <script> ohne Nonce läuft nicht.
 *            4. Variante B (nur rein statische Seite ohne fremde Inhalte und Nutzereingaben):
 *               script-src 'unsafe-inline', dafür bleibt die Seite vorgerendert.
 *            5. Referrer-Policy, nosniff und Permissions-Policy über headers() an alle Pfade hängen.
 *            6. 'unsafe-eval' nur im Entwicklungsmodus zulassen.
 *            7. Liegen API oder WebSocket auf einem anderen Origin, kommen die Origins aus der Env
 *               (https wird zusätzlich wss), statt sie fest einzutragen. Ein Zahlungsanbieter
 *               (hier Stripe Embedded Checkout) bekommt seine Hosts gezielt in script/connect/frame-src.
 *            8. poweredByHeader: false, und der Socket-Pfad läuft nicht durch proxy().
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: next.config.ts (Variante B); Variante A nach der Next-Doku
 *            „Content Security Policy“ ergänzt; Env-Origins, Stripe und Matcher aus
 *            myWebLib: skeletons/s4-community/frontend/proxy.ts, skeletons/s3-shop/frontend/proxy.ts
 *            und next.config.ts
 * Braucht:   next 16 (geprüft mit 16.4.6), react 19.
 * Starten:   Im Projekt zwei Dateien: Teil A als `proxy.ts` (vor Next 16: `middleware.ts`, Funktion
 *            `middleware`), der Rest als `next.config.ts`, hier wegen „eine Datei pro Sprache“ zusammen.
 *            Variante B: proxy.ts weglassen und USE_NONCE = false. Dann `npx next build && npx next start`.
 *            Prüfen: `curl -sI http://localhost:3000/ | grep -i content-security-policy`
 * Geprüft:   Variante B ja, am 2026-11-15: als next.config.ts in einer Mini-App mit `next build` +
 *            `next start` (Next 16.4.6); mit Playwright 1.63 (headless Chromium): Header auf / und
 *            Unterseite vorhanden, Seite hydriert (Klick-Zähler läuft), Bild von example.com wird
 *            blockiert, fetch nach example.com wird blockiert; mit `next dev` läuft die Seite ebenfalls.
 *            Variante A teilweise, am 2026-12-02: tsc --strict gegen next 16.2.4, dazu proxy() mit
 *            node und einem NextRequest direkt aufgerufen: mit API/WS-URL und Stripe-Key stehen
 *            https+wss und die Stripe-Hosts in der CSP, mit relativer API-URL nur 'self' und
 *            frame-src 'none'; poweredByHeader ist false. Nicht im laufenden `next start` geprüft.
 *            Am 2026-12-03 COOP, CORP, Origin-Agent-Cluster, X-Permitted-Cross-Domain-Policies ergänzt (aus
 *            myWebLib, Abgleich mit helmet 8.1.0): tsc --strict gegen next 16.4.6.
 */
import type { NextConfig } from 'next';
import { NextResponse, type NextRequest } from 'next/server';

const isDev = process.env.NODE_ENV === 'development';
// true = Variante A: Die CSP setzt proxy() pro Anfrage, headers() unten lässt sie weg.
const USE_NONCE = true;

// ── Fremde Origins, die die eigene App wirklich braucht ─────────────────────────────────────
// API und WebSocket liegen oft woanders (api.example.com, lokal :3000). Fest eingetragen bricht das
// beim nächsten Umzug; aus der Env gelesen stimmt die CSP immer mit der Konfiguration überein.
// Die NEXT_PUBLIC_*-Werte stehen zur Bauzeit fest, proxy() und next.config sehen dieselben.
function origins(...urls: string[]): string[] {
  return urls.flatMap((url) => {
    try {
      const { origin } = new URL(url);
      // connect-src unterscheidet Schemata: https://api… erlaubt KEIN wss://api…
      return [origin, origin.replace(/^http/, 'ws')];
    } catch {
      return []; // leer oder relativ ("/api/v1") = eigener Origin, steckt schon in 'self'
    }
  });
}

const apiOrigins = origins(process.env.NEXT_PUBLIC_API_URL ?? '', process.env.NEXT_PUBLIC_WS_URL ?? '');

// Zahlungsanbieter nur, wenn er eingeschaltet ist. Jede Zeile hier gehört auch in die Datenschutzerklärung.
const USE_STRIPE = Boolean(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY);
const stripe = USE_STRIPE
  ? {
      script: ' https://js.stripe.com',
      connect: ['https://api.stripe.com', 'https://checkout.stripe.com'],
      frame: 'https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com https://hooks.stripe.com',
    }
  : { script: '', connect: [] as string[], frame: '' };

function buildCsp(scriptSrc: string): string {
  return [
    // Auffangregel für alles, was unten nicht eigens genannt ist. Neue Ressourcenarten sind damit
    // automatisch auf die eigene Herkunft beschränkt.
    "default-src 'self'",

    // data: für kleine eingebettete Bilder (Platzhalter, Icons im CSS). Keine fremden Bildserver.
    "img-src 'self' data:",

    // Schriften liegen im Projekt (next/font lädt sie zur Bauzeit herunter). Kein Schriften-CDN.
    "font-src 'self'",

    // 'unsafe-inline' bei Styles: React/Next geben style-Attribute und <style>-Blöcke inline aus.
    // Das erlaubt nur Inline-CSS, weiterhin keine fremden Stylesheets und kein Skript.
    "style-src 'self' 'unsafe-inline'",

    scriptSrc,
    // Falls die Seite WebAssembly ausführt (im Original ein Emulator): zusätzlich 'wasm-unsafe-eval'.
    // Das erlaubt nur das Übersetzen von WebAssembly, nicht eval().

    // fetch/XHR/WebSocket nur zur eigenen Herkunft plus die Origins aus der Env. Hier fallen
    // eingeschleuste Analyse-Skripte auf. Im Entwicklungsmodus braucht Next ws: für Fast Refresh.
    // Set: API und WS auf demselben Host ergäben sonst doppelte Einträge.
    `connect-src ${[...new Set(["'self'", ...apiOrigins, ...stripe.connect])].join(' ')}${isDev ? ' ws:' : ''}`,

    // Web Worker nur aus eigenen Dateien. Startet eine Bibliothek Worker aus Blobs: `worker-src 'self' blob:`.
    "worker-src 'self'",
    "media-src 'self'",

    // Keine eingebetteten fremden Seiten (YouTube, Karten), keine Plugins.
    // Mit dem Snippet frontend/audio-medien/youtube-iframe-api-player: frame-src https://www.youtube-nocookie.com,
    // in Variante B zusätzlich https://www.youtube.com in script-src (die IFrame API); in Variante A lässt
    // 'strict-dynamic' das nachgeladene Skript zu. Dann aber in der Datenschutzerklärung nennen.
    // Ein eingeschalteter Zahlungsanbieter rendert seine Kasse in einem iframe.
    `frame-src ${stripe.frame || "'none'"}`,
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
}

// 'unsafe-eval' braucht nur der Entwicklungsserver (Fast Refresh); in Produktion bleibt es weg.
const devEval = isDev ? " 'unsafe-eval'" : '';

// ── Variante A (Standard): Nonce pro Anfrage. Im Projekt: proxy.ts ─────────────────────────
// Nur Skripte mit dem Nonce dieser Antwort laufen; 'strict-dynamic' erlaubt, was sie selbst nachladen
// (Next-Chunks). Ein über Nutzerinhalt eingeschleustes <script> oder onclick="…" läuft nicht.
// Preis: Jede Seite muss pro Anfrage gerendert werden (kein Vorrendern, kein CDN-Cache des HTML). Dafür im
// Root-Layout `await connection()` (next/server) aufrufen: Eine vorgerenderte Seite hätte keinen Nonce, ihre
// Skripte würden blockiert, die Seite wäre tot.
// Next liest den Nonce aus dem CSP-Header der Anfrage und setzt ihn an seine eigenen Skripte. Eigene
// <Script>-Tags bekommen ihn per `nonce={(await headers()).get('x-nonce') ?? undefined}`.
export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID()); // pro Anfrage neu, nicht erratbar
  // Bei 'strict-dynamic' ignorieren moderne Browser die Host-Liste; der Stripe-Host bleibt für ältere.
  const csp = buildCsp(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${stripe.script}${devEval}`);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // Statische Dateien und Prefetches brauchen keinen eigenen Nonce. socket.io: Läuft der WebSocket
  // über denselben Host (Rewrite oder Reverse Proxy), hat der Handshake nichts im proxy() verloren.
  matcher: [{
    source: '/((?!api|socket.io|_next/static|_next/image|favicon.ico).*)',
    missing: [{ type: 'header', key: 'next-router-prefetch' }, { type: 'header', key: 'purpose', value: 'prefetch' }],
  }],
};

// ── Variante B (nur statisch): 'unsafe-inline'. Im Projekt: in next.config.ts ───────────────
// Next schreibt seine Hydrationsdaten in Inline-Skripte; ohne Nonce geht das nur mit 'unsafe-inline'.
// Damit läuft aber auch jedes eingeschleuste Inline-Skript: Die CSP schützt dann nicht mehr vor XSS,
// nur noch vor fremden Servern. Vertretbar NUR, wenn die Seite keine fremden Inhalte und keine
// Nutzereingaben ausgibt (Visitenkarte, Lebenslauf).
const staticCsp = buildCsp(`script-src 'self' 'unsafe-inline'${stripe.script}${devEval}`);

const securityHeaders = [
  ...(USE_NONCE ? [] : [{ key: 'Content-Security-Policy', value: staticCsp }]),
  // Fremde Seiten erfahren bei einem Klick nur die Herkunft (https://example.com), nicht den Pfad.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Der Browser soll den Content-Type nicht erraten (hochgeladene Datei wird sonst evtl. als Skript gelesen).
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Gerätefunktionen pauschal abschalten, auch für eingebettete Inhalte. Das Original führte noch
  // `interest-cohort=()` auf; das Merkmal gibt es nicht mehr und Chrome meldet es als unbekannt.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  // Wie die Standard-Header von helmet 8.1.0 (MIT). Popups/fremde Fenster bekommen keinen Zugriff auf dieses.
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  // Fremde Seiten dürfen Dateien von hier nicht per <img>/<script> einbinden (sonst: cross-origin).
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  // Eigener Prozess je Herkunft; alte Plugins bekommen keine domainübergreifenden Richtlinien.
  { key: 'Origin-Agent-Cluster', value: '?1' },
  { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
];

const nextConfig: NextConfig = {
  // Kein `X-Powered-By: Next.js`: verrät nur das Framework (und damit passende Lücken).
  poweredByHeader: false,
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
 * - Bei rein statischem Export (`output: 'export'`) greifen weder headers() noch proxy(); dann setzt
 *   der Webserver die Header (siehe csp-und-sicherheits-header.conf, ohne Inline-Skripte).
 */
