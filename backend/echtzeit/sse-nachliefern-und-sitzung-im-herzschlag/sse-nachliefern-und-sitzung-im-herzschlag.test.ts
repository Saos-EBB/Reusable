// Tests zu sse-nachliefern-und-sitzung-im-herzschlag.ts: echter node:http-Server auf Port 0, fetch als Client.
// Starten: node --test sse-nachliefern-und-sitzung-im-herzschlag.test.ts
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { SseKanal, fuerModul, type Nutzer } from "./sse-nachliefern-und-sitzung-im-herzschlag.ts";

/** Liest SSE-Blöcke (bis zur Leerzeile) aus einer fetch-Antwort. "<ende>" heißt: Server hat geschlossen. */
function leser(r: Response) {
  const rd = r.body!.getReader();
  const dec = new TextDecoder();
  let rest = "";
  return {
    async naechster(ms = 2000): Promise<string> {
      const frist = Date.now() + ms;
      for (;;) {
        const i = rest.indexOf("\n\n");
        if (i >= 0) { const b = rest.slice(0, i); rest = rest.slice(i + 2); return b; }
        const zeit = frist - Date.now();
        if (zeit <= 0) throw new Error("Timeout");
        let t: NodeJS.Timeout | undefined;
        const { value, done } = await Promise.race([
          rd.read(),
          new Promise<never>((_, nein) => { t = setTimeout(() => nein(new Error("Timeout")), zeit); }),
        ]).finally(() => clearTimeout(t));
        if (done) return "<ende>";
        rest += dec.decode(value, { stream: true });
      }
    },
    /** Nächster Block, der kein Ping ist (Gesamtfrist, sonst liefen Pings endlos weiter). */
    async ohnePing(ms = 2000): Promise<string> {
      const frist = Date.now() + ms;
      for (;;) { const b = await this.naechster(Math.max(1, frist - Date.now())); if (b !== ": ping") return b; }
    },
    zu: () => rd.cancel(),
  };
}

/** Sitzungen = Map Sitzungs-Header → Nutzer; im Projekt wäre das Cookie + DB-Abfrage. */
async function aufbau(sitzungen: Map<string, Nutzer>, herzschlagMs = 25_000) {
  const authentifiziere = async (req: IncomingMessage) => sitzungen.get(String(req.headers["x-sitzung"])) ?? null;
  const kanal = new SseKanal({ authentifiziere, herzschlagMs });
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/events") return void kanal.verbinde(req, res);
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`;
  const verbinde = (sitzung?: string, letzte?: number) => fetch(url, {
    headers: { ...(sitzung ? { "x-sitzung": sitzung } : {}), ...(letzte !== undefined ? { "last-event-id": String(letzte) } : {}) },
  });
  const stoppen = () => { kanal.stoppen(); return new Promise<void>((ok) => server.close(() => ok())); };
  return { kanal, verbinde, stoppen };
}

const warteBis = async (f: () => boolean) => {
  for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(f());
};

test("ohne Sitzung 401; Ziel nutzer nur an diesen Nutzer, Ziel recht an alle mit dem Recht", async () => {
  const s = new Map<string, Nutzer>([
    ["a", { id: "anna", rechte: new Set(["shop.admin"]) }],
    ["b", { id: "bert", rechte: new Set() }],
  ]);
  const { kanal, verbinde, stoppen } = await aufbau(s);
  try {
    assert.equal((await verbinde()).status, 401);
    const ra = await verbinde("a"), rb = await verbinde("b");
    assert.equal(ra.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.equal(ra.headers.get("x-accel-buffering"), "no");
    const a = leser(ra), b = leser(rb);
    assert.equal(await a.naechster(), "retry: 3000");
    assert.equal(await b.naechster(), "retry: 3000");
    await warteBis(() => kanal.anzahl === 2);

    kanal.an({ nutzer: "bert" }, "chat.neu", { text: "nur für bert" });
    kanal.an({ recht: "shop.admin" }, "shop.alarm", { art: "reklamation" });
    kanal.an({ nutzer: "anna" }, "chat.neu", { text: "zwei\nZeilen" });

    assert.equal(await b.naechster(), 'id: 1\ndata: {"event":"chat.neu","daten":{"text":"nur für bert"}}');
    assert.equal(await a.naechster(), 'id: 2\ndata: {"event":"shop.alarm","daten":{"art":"reklamation"}}');
    assert.equal(await a.naechster(), 'id: 3\ndata: {"event":"chat.neu","daten":{"text":"zwei\\nZeilen"}}');
    await assert.rejects(b.naechster(150), /Timeout/); // bert bekommt weder den Alarm noch annas Nachricht

    assert.throws(() => kanal.an({ nutzer: "anna" }, "x.neu\nevent: boese", 1), /Eventname ungültig/);
    await a.zu(); await b.zu();
    await warteBis(() => kanal.anzahl === 0);
  } finally {
    await stoppen();
  }
});

test("Abbruch und Reconnect mit Last-Event-ID liefert genau die verpassten eigenen Events", async () => {
  const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set(["shop.admin"]) }]]);
  const { kanal, verbinde, stoppen } = await aufbau(s);
  try {
    const a1 = leser(await verbinde("a"));
    assert.equal(await a1.naechster(), "retry: 3000");
    await warteBis(() => kanal.anzahl === 1);
    kanal.an({ nutzer: "anna" }, "x.eins", 1);
    const erstes = await a1.naechster();
    assert.equal(erstes, 'id: 1\ndata: {"event":"x.eins","daten":1}');
    const letzte = Number(/^id: (\d+)/.exec(erstes)![1]); // das merkt sich EventSource

    await a1.zu(); // Netz weg
    await warteBis(() => kanal.anzahl === 0);
    kanal.an({ nutzer: "anna" }, "x.zwei", 2);
    kanal.an({ nutzer: "bert" }, "x.fremd", 3);      // nicht für anna
    kanal.an({ recht: "shop.admin" }, "shop.alarm", 4);
    kanal.an({ recht: "konto.admin" }, "konto.x", 5); // Recht fehlt

    const a2 = leser(await verbinde("a", letzte));
    assert.equal(await a2.naechster(), "retry: 3000");
    assert.equal(await a2.naechster(), 'id: 2\ndata: {"event":"x.zwei","daten":2}');
    assert.equal(await a2.naechster(), 'id: 4\ndata: {"event":"shop.alarm","daten":4}');
    // danach live weiter, ohne Lücke und ohne Doppel
    kanal.an({ nutzer: "anna" }, "x.drei", 6);
    assert.equal(await a2.naechster(), 'id: 6\ndata: {"event":"x.drei","daten":6}');
    await assert.rejects(a2.naechster(150), /Timeout/);

    // Unsinn im Header wird ignoriert: nichts nachgeliefert
    const a3 = leser(await verbinde("a", "abc" as unknown as number));
    assert.equal(await a3.naechster(), "retry: 3000");
    await assert.rejects(a3.naechster(150), /Timeout/);
    await a2.zu(); await a3.zu();
  } finally {
    await stoppen();
  }
});

test("Ringpuffer hält nur die letzten N Events", async () => {
  const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set() }]]);
  const authentifiziere = async (req: IncomingMessage) => s.get(String(req.headers["x-sitzung"])) ?? null;
  const kanal = new SseKanal({ authentifiziere, puffer: 2 });
  const server = createServer((req, res) => void kanal.verbinde(req, res));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    for (let i = 1; i <= 4; i++) kanal.an({ nutzer: "anna" }, "x.n", i);
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers: { "x-sitzung": "a", "last-event-id": "0" } });
    const a = leser(r);
    assert.equal(await a.naechster(), "retry: 3000");
    assert.equal(await a.naechster(), 'id: 3\ndata: {"event":"x.n","daten":3}'); // 1 und 2 sind verdrängt
    assert.equal(await a.naechster(), 'id: 4\ndata: {"event":"x.n","daten":4}');
    await a.zu();
  } finally {
    kanal.stoppen();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});

test("Herzschlag prüft die Sitzung: neue Rechte gelten, abgemeldet → Verbindung zu", async () => {
  const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set() }]]);
  const { kanal, verbinde, stoppen } = await aufbau(s, 40); // kurze Frist statt 25 s
  try {
    const a = leser(await verbinde("a"));
    assert.equal(await a.naechster(), "retry: 3000");
    await warteBis(() => kanal.anzahl === 1);
    kanal.an({ recht: "shop.admin" }, "shop.alarm", 1); // anna hat das Recht noch nicht

    s.set("a", { id: "anna", rechte: new Set(["shop.admin"]) }); // Recht vergeben
    assert.equal(await a.naechster(), ": ping");                 // Herzschlag hat neu geprüft
    kanal.an({ recht: "shop.admin" }, "shop.alarm", 2);
    assert.equal(await a.ohnePing(), 'id: 2\ndata: {"event":"shop.alarm","daten":2}');

    s.delete("a"); // abgemeldet oder gesperrt: authentifiziere liefert null
    assert.equal(await a.ohnePing(), "<ende>");
    await warteBis(() => kanal.anzahl === 0);
  } finally {
    await stoppen();
  }
});

test("Herzschlag: anderer Nutzer hinter derselben Sitzung → zu; Fehler beim Prüfen → offen lassen", async () => {
  const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set() }]]);
  let fehler = 0;
  let wirf = false;
  const authentifiziere = async (req: IncomingMessage) => {
    if (wirf) throw new Error("DB weg");
    return s.get(String(req.headers["x-sitzung"])) ?? null;
  };
  const kanal = new SseKanal({ authentifiziere, herzschlagMs: 30, warn: () => { fehler++; } });
  const server = createServer((req, res) => void kanal.verbinde(req, res));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const a = leser(await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers: { "x-sitzung": "a" } }));
    assert.equal(await a.naechster(), "retry: 3000");
    wirf = true;
    await warteBis(() => fehler >= 2);
    assert.equal(kanal.anzahl, 1); // noch offen
    wirf = false;
    s.set("a", { id: "bert", rechte: new Set() });
    assert.equal(await a.ohnePing(), "<ende>");
    await warteBis(() => kanal.anzahl === 0);
  } finally {
    kanal.stoppen();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});

test("fuerModul: nur eigenes Präfix; stoppen() beendet offene Verbindungen sofort", async () => {
  const s = new Map<string, Nutzer>([["a", { id: "anna", rechte: new Set(["shop.admin"]) }]]);
  const { kanal, verbinde, stoppen } = await aufbau(s);
  const shop = fuerModul("shop", kanal);
  const a = leser(await verbinde("a"));
  assert.equal(await a.naechster(), "retry: 3000");
  await warteBis(() => kanal.anzahl === 1);
  shop.an({ recht: "shop.admin" }, "shop.alarm", { art: "dispute" });
  assert.equal(await a.naechster(), 'id: 1\ndata: {"event":"shop.alarm","daten":{"art":"dispute"}}');
  assert.throws(() => shop.an({ nutzer: "anna" }, "konto.gesperrt", {}), /darf 'konto.gesperrt' nicht senden/);

  const t = performance.now();
  await stoppen(); // ohne kanal.stoppen() hinge server.close() an der offenen Verbindung
  assert.ok(performance.now() - t < 1000, `Stopp dauerte ${Math.round(performance.now() - t)} ms`);
  assert.equal(await a.naechster(), "<ende>");
  assert.equal(kanal.anzahl, 0);
});

test("Client bricht während authentifiziere ab: nichts eingetragen, verbinde() endet", async () => {
  let freigeben!: () => void;
  const tor = new Promise<void>((ok) => { freigeben = ok; });
  let angefragt!: () => void;
  const angekommen = new Promise<void>((ok) => { angefragt = ok; });
  const kanal = new SseKanal({
    authentifiziere: async () => { angefragt(); await tor; return { id: "anna", rechte: new Set<string>() }; },
    herzschlagMs: 20,
  });
  let lauf: Promise<void> | undefined;
  let zu!: () => void;
  const geschlossen = new Promise<void>((ok) => { zu = ok; });
  const server = createServer((req, res) => { res.on("close", zu); lauf = kanal.verbinde(req, res); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const ab = new AbortController();
    const anfrage = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/events`, { signal: ab.signal });
    await angekommen;
    ab.abort();
    await assert.rejects(anfrage);
    await geschlossen; // 'close' ist gefeuert, bevor authentifiziere fertig ist
    freigeben();
    const ergebnis = await Promise.race([lauf!.then(() => "fertig"), new Promise((r) => setTimeout(() => r("haengt"), 500))]);
    assert.equal(ergebnis, "fertig");
    assert.equal(kanal.anzahl, 0);
  } finally {
    kanal.stoppen();
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});
