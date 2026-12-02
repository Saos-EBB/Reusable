// Smoke-Test gegen einen laufenden Stack, API-Variante: eine Datei, keine Pakete, nur fetch
//
// Wozu:      Nach `docker compose up` oder einem Deploy in Sekunden sehen, ob der ganze Weg steht: Seiten, API,
//            Sperren ohne Login, Login mit Rolle, eine Regel, die der Server durchsetzen muss. Kein Test-Framework,
//            keine Abhängigkeit: läuft in der CI, auf dem Server und lokal mit `node`.
// Ablauf:    1. ok(name, bedingung, info) druckt "ok"/"FAIL" und zählt Fehler; am Ende Exit 1, wenn einer da war.
//               Alle Prüfungen laufen durch, statt beim ersten Fehler abzubrechen: ein Lauf zeigt alles.
//            2. Bis zu 30 s auf den Stack warten (Health-Endpunkt), denn direkt nach `up` antwortet der Proxy oft
//               schon mit 502, die API aber noch nicht.
//            3. json() meldet eine leere oder Nicht-JSON-Antwort verständlich ("Stack noch nicht bereit?") statt
//               "Unexpected end of JSON input".
//            4. redirect: "manual": eine Umleitung auf /login zählt nicht still als 200.
//            5. Fehlen die Login-Daten, wird der Login-Teil übersprungen, aber LAUT (Warnung auf stderr): ein grüner
//               Lauf ohne Login-Test sieht sonst aus wie ein vollständiger.
// Herkunft:  myWebLib: skeletons/s3-shop/smoke.mjs, skeletons/s2-product/smoke.mjs
// Braucht:   Node 18+ (fetch). Pfade unten an die eigene Anwendung anpassen.
// Starten:   ADMIN_EMAIL=… ADMIN_PASSWORD=… node smoke-test-gegen-laufenden-stack.api.mjs http://localhost:8080
// Geprüft:   ja, am 2026-12-02 mit Node 22.23 gegen einen kleinen Node-Server mit diesen Routen: alles grün, mit
//            und ohne Login-Daten (Warnung erscheint), und mit absichtlich offener Verwaltung (Exit 1).

const base = (process.argv[2] ?? "http://localhost:8080").replace(/\/$/, "");
let failed = 0;
const ok = (name, cond, extra = "") => {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${extra !== "" ? ` (${extra})` : ""}`);
  if (!cond) failed++;
};
const get = (p, init) => fetch(base + p, { redirect: "manual", ...init });
const post = (p, body, headers = {}) =>
  get(p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

// Json lesen; leere/Nicht-JSON-Antwort (z. B. 502 vom Proxy beim Start) verständlich melden
const json = async (r, what) => {
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    throw new Error(`${what}: keine JSON-Antwort (Status ${r.status}, ${t.slice(0, 60) || "leer"}), Stack noch nicht bereit?`);
  }
};

try {
  // 1. Warten, bis die API antwortet (höchstens ~30 s)
  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    up = (await get("/api/health").catch(() => null))?.status === 200;
    if (!up) await new Promise((res) => setTimeout(res, 1000));
  }
  ok("API erreichbar", up);

  // 2. Seiten
  for (const p of ["/", "/impressum", "/datenschutz", "/login"]) {
    const r = await get(p);
    ok(`Seite ${p}`, r.status === 200, r.status);
  }

  // 3. Daten
  const products = await json(await get("/api/products"), "/api/products");
  ok("Produktliste", Array.isArray(products) && products.length > 0, `${products.length ?? "?"} Einträge`);

  // 4. Regeln, die der SERVER durchsetzen muss
  ok("Verwaltung ohne Login gesperrt", (await get("/api/admin/orders")).status === 401);
  if (Array.isArray(products) && products[0]) {
    const r = await post("/api/checkout", { items: [{ sku: products[0].sku, quantity: 1, priceCents: 1 }] });
    ok("Preis vom Browser wird abgelehnt", r.status === 400, r.status);
  }

  // 5. Login, wenn Zugangsdaten da sind, sonst laut überspringen
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (email && password) {
    const bad = await post("/api/auth/login", { email, password: "falsch-falsch-falsch" });
    ok("Login mit falschem Passwort", bad.status === 401, bad.status);
    const l = await post("/api/auth/login", { email, password });
    const cookie = l.headers.get("set-cookie")?.split(";")[0] ?? "";
    ok("Login", l.status === 200 && cookie.startsWith("session="), l.status);
    const me = await json(await get("/api/auth/me", { headers: { cookie } }), "/api/auth/me");
    ok("Rolle owner", me.user?.role === "owner", me.user?.role);
    ok("Verwaltung mit Login", (await get("/api/admin/orders", { headers: { cookie } })).status === 200);
  } else {
    console.warn("WARNUNG: Login NICHT getestet (ADMIN_EMAIL/ADMIN_PASSWORD fehlen)");
  }
} catch (e) {
  ok("Ausnahme", false, e.message);
}

console.log(failed ? `\n${failed} Fehler` : "\nAlles grün");
process.exit(failed ? 1 : 0);
