# Ein Origin für Browser und Backend: Rewrites (Next) bzw. Dev-Proxy (Vite)

```
Wozu:      Der Browser kennt nur den Frontend-Origin und spricht relative Pfade an (/uploads/…, /api/…, /ws).
           Der Frontend-Server reicht sie an das Backend weiter. Cookies, CSRF und Bild-URLs funktionieren
           so ohne festen Backend-Host im Markup.
Ablauf:    1. Im Markup und in fetch() nur relative Pfade verwenden.
           2. Im Frontend-Server eine Regelliste "Pfadmuster → Backend-URL" hinterlegen.
           3. Die Backend-Adresse kommt aus einer serverseitigen Env-Variable (im Container der Service-Name).
Herkunft:  YourBrand: frontend/next.config.ts; eigenes Projekt (privat): frontend/next.config.ts;
           eigenes Projekt (privat): frontend/vite.config.ts
Braucht:   next bzw. vite (die Konfigurationen unten); das Beispiel daneben braucht nichts
Starten:   node backend-proxy-rewrites.ts   (Beispiel daneben: dasselbe Prinzip ohne Framework)
Geprüft:   nein, die Next-/Vite-Ausschnitte unten sind nicht ausgeführt. Das Beispiel daneben läuft
           (am 2026-11-15 mit node backend-proxy-rewrites.ts).
```

## Problem

Frontend (z. B. `:3001`) und Backend (z. B. `:3000`) sind zwei Origins. Daraus folgt:

- Bild-URLs im Markup enthalten den Backend-Host. Der stimmt lokal, im Container und in Produktion nie gleichzeitig.
- Session-Cookies (`SameSite=Lax`, httpOnly) und CSRF-Schutz brauchen denselben Site-Kontext, sonst CORS-Sonderfälle.
- Mit mehreren Mandanten muss jeder Browser das Backend *seines* Mandanten treffen.

## Lösung

Der Browser spricht nur den Frontend-Origin an. Der Frontend-Server leitet bestimmte Pfade an das Backend weiter.

Next.js (`next.config.ts`):

```ts
// Serverseitig gelesen: auf dem Host localhost, im Container der Service-Name (http://backend:3000).
const backendInternalUrl = process.env.BACKEND_INTERNAL_URL ?? 'http://localhost:3000';

const nextConfig: NextConfig = {
  output: 'standalone', // nur fürs Docker-Image: kleiner eigener Server ohne node_modules
  rewrites: async () => [
    { source: '/uploads/:path*',      destination: `${backendInternalUrl}/uploads/:path*` },
    { source: '/api/v1/media/:name',  destination: `${backendInternalUrl}/api/v1/media/:name` },
    { source: '/socket.io/:path*',    destination: `${backendInternalUrl}/socket.io/:path*` },
  ],
  // next/image lädt fremde Hosts nur, wenn sie hier erlaubt sind (nötig, solange noch absolute URLs vorkommen).
  images: { remotePatterns: [{ protocol: 'http', hostname: 'localhost', port: '3000', pathname: '/uploads/**' }] },
};
```

Vite (`vite.config.ts`, nur Dev-Server; in Produktion übernimmt das der Reverse Proxy davor):

```ts
const api = process.env.VITE_PROXY_API ?? 'http://localhost:8000';
const ws  = process.env.VITE_PROXY_WS  ?? 'ws://localhost:8001';

export default defineConfig({
  server: {
    proxy: {
      '/api': { target: api },
      '/ws':  { target: ws, ws: true }, // ohne ws: true wird der Upgrade-Request nicht durchgereicht
    },
  },
});
```

Fallstricke:

- `BACKEND_INTERNAL_URL` ist **serverseitig** und darf ein interner Name sein. Alles mit `NEXT_PUBLIC_*` wird
  beim Build in das Browser-Bundle geschrieben; dort hat ein interner Hostname nichts verloren.
- Rewrites werden beim Start bzw. Build ausgewertet. Die Env-Variable muss also dann schon gesetzt sein.
- Die Regeln eng halten (genau die Pfade, die das Markup braucht). Eine Regel `/api/v1/:path*` leitet die ganze
  API durch das Frontend; das war im Ursprungsprojekt nur vorübergehend für einen Demo-Tunnel so.
- Die Reihenfolge zählt: die erste passende Regel gewinnt, also speziell vor allgemein.

## Aufbau

```
Browser ──  GET /uploads/a.png  ──▶  Frontend-Server (ein Origin)
                                        │  Regel: /uploads/:path* → BACKEND_INTERNAL_URL
                                        ▼
                                     Backend (intern, pro Mandant ein eigenes)
```

## Wann sinnvoll

- Auth über Cookies; Frontend und Backend sollen für den Browser "same-site" sein.
- Hochgeladene Dateien werden per relativem Pfad im Markup eingebunden.
- Mehrere Mandanten mit je eigenem Backend hinter je eigenem Frontend.
- Lokale Entwicklung soll sich wie Produktion verhalten (gleiche Pfade, keine CORS-Ausnahmen).

## Wann nicht

- Ein Reverse Proxy (Caddy, nginx) vor beiden Diensten verteilt die Pfade ohnehin: dann reicht der Proxy im
  Dev-Server, in Produktion ist nichts weiter nötig.
- Große Downloads oder Streams in hoher Zahl: jeder Request läuft dann durch den Node-Prozess des Frontends.
- Öffentliche API für fremde Clients: die brauchen eine eigene, stabile Adresse und CORS.

## Nachteile

- Ein zusätzlicher Sprung je Request, Fehler des Backends erscheinen als Fehler des Frontends.
- Zwei Stellen müssen zusammenpassen: Pfade im Markup und die Regelliste. Fehlt eine Regel, gibt es ein 404
  vom Frontend, das wie ein fehlendes Bild aussieht.
- WebSockets über Next-Rewrites sind heikler als über einen echten Reverse Proxy; im Zweifel dort terminieren.

## Herkunft

YourBrand `frontend/next.config.ts` (Kommentar: `BACKEND_INTERNAL_URL` ist pro Mandant gesetzt, "damit trifft es
immer das richtige Backend"), shop00 `frontend/next.config.ts` (`output: 'standalone'`, `/socket.io`-Rewrite),
YourBrand.0.1 `frontend/vite.config.ts` (Kommentar: ein Origin, damit Session-Cookie und CSRF wie in Produktion
funktionieren).
