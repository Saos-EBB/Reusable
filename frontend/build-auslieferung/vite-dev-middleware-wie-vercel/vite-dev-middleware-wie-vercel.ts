/*
Vercel-Redirects, Rewrites und API-Routen im Vite-Dev-Server nachbauen (vite.config.ts)

Wozu:      `vercel.json` (Redirects, Rewrites) und Funktionen unter `api/` wirken nur auf Vercel.
           Lokal mit `vite` oder `vite preview` fehlen sie: "/" leitet nicht um, "/api/…" liefert 404.
           Zwei kleine Plugins hängen dieselben Regeln als Middleware vor den Vite-Server, ohne
           `vercel dev` und ohne Login.
Ablauf:    1. Routen-Middleware: Pfad ohne Query und Hash bestimmen.
           2. Redirect: Status 302/308 und Location setzen, Antwort beenden.
           3. Rewrite: nur `req.url` umschreiben und `next()` rufen, Vite liefert dann die andere Datei.
           4. Die Middleware in `configureServer` UND `configurePreviewServer` eintragen.
           5. API-Plugin: unter `/api/…` denselben Handler-Kern aufrufen, den die Vercel-Funktion benutzt.
Herkunft:  eigenes Projekt (privat): vite.config.ts, vercel.json
Braucht:   vite 8 (geprüft mit 8.3.8)
Starten:   als `vite.config.ts` neben eine `index.html` und eine `app.html` legen, dann `npx vite`
           (Vite lädt die Konfiguration direkt als TypeScript).
Geprüft:   ja, am 2026-11-15: mit `npx vite --port 5199` und `npx vite preview` gestartet und per fetch geprüft
           (302 auf "/", 308 auf "/old", Rewrite "/app/x" liefert app.html, "/api/status" liefert JSON)

Dazu gehörende vercel.json (muss von Hand synchron bleiben, es gibt keinen gemeinsamen Ursprung):
  {
    "cleanUrls": true,
    "redirects": [
      { "source": "/",    "destination": "/app", "permanent": false },
      { "source": "/old", "destination": "/app", "permanent": true }
    ],
    "rewrites": [{ "source": "/app/:path*", "destination": "/app" }]
  }
*/
import { defineConfig, type Connect, type Plugin } from "vite";

// ---------------------------------------------------------------- Routen wie in vercel.json
const redirects: { from: string; to: string; permanent: boolean }[] = [
  { from: "/", to: "/app", permanent: false },
  { from: "/old", to: "/app", permanent: true },
];
// Alles unter /app/… zeigt dieselbe Seite; sie liest den Rest des Pfads selbst aus location.
const rewrites: { pattern: RegExp; to: string }[] = [
  { pattern: /^\/app(\/.*)?$/, to: "/app.html" }, // deckt auch "cleanUrls" ab: /app ohne .html
];

const siteRoutes: Connect.NextHandleFunction = (req, res, next) => {
  // req.url enthält die Query. Wer "/" mit === vergleicht, verpasst "/?ref=mail".
  const [path, rest = ""] = splitUrl(req.url ?? "/");
  const redirect = redirects.find((r) => r.from === path);
  if (redirect) {
    res.statusCode = redirect.permanent ? 308 : 302; // dieselben Codes, die Vercel sendet
    res.setHeader("location", redirect.to + rest);
    res.end();
    return;
  }
  const rewrite = rewrites.find((r) => r.pattern.test(path));
  // Rewrite = die Adresszeile bleibt, nur die ausgelieferte Datei ändert sich.
  if (rewrite) req.url = rewrite.to + rest;
  next();
};

function splitUrl(url: string): [path: string, rest: string] {
  const at = url.search(/[?#]/);
  return at < 0 ? [url, ""] : [url.slice(0, at), url.slice(at)];
}

function siteRoutesPlugin(): Plugin {
  return {
    name: "site-routes",
    // Fallstrick: `vite preview` ist ein anderer Server mit eigenem Hook. Wer nur configureServer
    // setzt, hat die Routen im Dev-Server, aber nicht beim Testen des fertigen Builds.
    configureServer(server) { server.middlewares.use(siteRoutes); },
    configurePreviewServer(server) { server.middlewares.use(siteRoutes); },
  };
}

// ---------------------------------------------------------------- API-Route lokal bedienen
// Der Kern liegt im echten Projekt in einer eigenen Datei (z. B. api/_status.ts) und wird von
// api/status.ts (Vercel-Funktion) und von hier importiert. So gibt es die Logik nur einmal.
async function loadStatus(): Promise<{ ok: boolean; at: string }> {
  return { ok: true, at: new Date().toISOString() };
}

function devApiPlugin(): Plugin {
  const handler: Connect.NextHandleFunction = async (_req, res) => {
    const data = await loadStatus().catch(() => null);
    res.statusCode = data ? 200 : 502;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(data));
  };
  return {
    name: "dev-api-status",
    // use(pfad, handler) greift für den Pfad und alles darunter.
    configureServer(server) { server.middlewares.use("/api/status", handler); },
    configurePreviewServer(server) { server.middlewares.use("/api/status", handler); },
  };
}

export default defineConfig({
  plugins: [siteRoutesPlugin(), devApiPlugin()],
  build: {
    // Vite baut von sich aus nur index.html; app.html muss als weiterer Einstieg genannt werden,
    // sonst fehlt sie in dist/ und `vite preview` hat nichts zum Ausliefern.
    rollupOptions: { input: ["index.html", "app.html"] },
  },
});
