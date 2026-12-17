/*
 * Idempotency-Key im Header plus Inhalts-Hash: gleicher Schlüssel mit anderem Body gibt 409, Wiederholen setzt fort
 * Wozu:      Ein Checkout (POST, legt eine Bestellung an) wird wiederholt: Doppelklick, Reload, Netz weg nach dem
 *            Absenden, Retry im Client. Jede Wiederholung soll dieselbe Bestellung treffen, nie eine zweite anlegen.
 *            Der Client schickt dafür je Kassenvorgang einen Schlüssel im Header `Idempotency-Key`; der Server
 *            speichert ihn UNIQUE an der Bestellung und dazu einen Hash über den Inhalt. So erkennt er auch den
 *            Fehlerfall „derselbe Schlüssel, aber anderer Warenkorb“ und lehnt ihn mit 409 ab, statt still die
 *            alte Bestellung zurückzugeben.
 * Ablauf:    Client: 1. Schlüssel je Vorgang erzeugen (crypto.randomUUID) und mit dem Inhalt in sessionStorage
 *               ablegen. Gleicher Inhalt -> gleicher Schlüssel, geänderter Inhalt -> neuer Schlüssel (holeSchluessel).
 *            2. Bei Erfolg den Schlüssel löschen; bei 503 behalten, damit „noch einmal senden“ fortsetzt.
 *            Server: 1. Header per Regex prüfen (8 bis 100 Zeichen A-Z a-z 0-9 _ -), sonst 400.
 *            2. Kanonischer Hash: Warenkorb zusammenfassen und sortieren, Rabattcode normalisieren, Nutzer-ID dazu,
 *               JSON -> SHA-256. Reihenfolge der Positionen oder Leerzeichen im Code ändern den Hash nicht.
 *            3. Zeile zum Schlüssel suchen. Keine da: in EINER Transaktion anlegen mit
 *               `INSERT … ON CONFLICT (idem_schluessel) DO NOTHING RETURNING id`. Kommt keine Zeile zurück, hat
 *               eine parallele Anfrage gewonnen: ROLLBACK (auch der Positionen, Sperren usw.), dann deren Zeile lesen.
 *               (Ohne ON CONFLICT kommt derselbe Fall als 23505 auf dem UNIQUE-Index an und wird genauso behandelt.)
 *            4. Hash der gefundenen Zeile != eigener Hash -> 409 (Schlüssel mit anderem Inhalt wiederverwendet).
 *            5. Status 'offen' -> Zahlung starten (externer Dienst, mit eigener Referenz je Bestellung).
 *               Scheitert das: 503 mit der Bestell-ID. Die Bestellung bleibt, derselbe Schlüssel setzt beim nächsten
 *               Versuch bei Schritt 5 fort, ohne eine zweite anzulegen.
 *            6. 201 mit ID und Zahlungs-URL, bei Erstaufruf und bei Wiederholung gleich.
 * Herkunft:  Saos' eigener Code, myWebLib: module/bestellung/src/index.ts (Route POST /api/bestellung/checkout,
 *            IDEM, finde, legeAn, Verloren, zahlungFuer), module/bestellung/src/rechnen.ts (fasseZusammen,
 *            normalisiereCode), module/bestellung/ui/seiten.tsx (holeSchluessel, bestelle),
 *            module/bestellung/sql/001.sql. Hier ohne Kernel (reiner node:http-Server) und ohne Versand, Rabattlogik,
 *            Pfand, Mails, Audit. Abweichung: sortiert nach Codepunkten statt localeCompare (der Hash soll nicht
 *            von der ICU-Version abhängen).
 *            Abgrenzung: backend/zahlung/idempotency-keys-fuer-zahlungsaufrufe ist die AUSGEHENDE Seite (wir als
 *            Client des Zahlungsanbieters, Schlüssel aus dem Fachzustand); hier geht es um die EINGEHENDE Seite
 *            (wir als Server, Schlüssel vom Client). db/buchungen-nummern/guthaben-ledger-idempotent nimmt einen
 *            Schlüssel mit anderem Inhalt still als „schon gebucht“ hin, das schließt hier der Hash.
 *            Reihenfolge Anlegen -> externer Aufruf: architektur/entscheidungen/externer-aufruf-und-transaktion-reihenfolge.
 * Braucht:   Node 22.18+ (führt .ts direkt aus), PostgreSQL 13+, npm-Paket pg 8. Schema: idempotency-key-header-mit-inhalts-hash.sql
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGPASSWORD=… PGDATABASE=postgres \
 *              node idempotency-key-header-mit-inhalts-hash.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1, arbeitet nur im Schema demo_idem (legt es an,
 *            spielt die .sql-Datei ein, löscht es am Ende); ein Import der Funktionen löscht nichts.
 * Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (Node 26.15, pg 8.23.1, PostgreSQL 16.16 im Wegwerf-Container
 *            postgres:16-alpine; das Image 17-alpine ließ sich an dem Tag nicht ziehen) und `tsc --noEmit --strict
 *            --module nodenext --types node --lib es2022,dom` (TypeScript 7.0.2): zwei parallele Anfragen mit demselben
 *            Schlüssel, beide nach der Suche und vor dem Insert (Verlierer-Pfad erzwungen) -> eine Zeile, gleiche ID,
 *            keine Positionen vom Verlierer; 10 parallele ohne Erzwingen -> eine Zeile; anderer Body / anderer Nutzer
 *            mit demselben Schlüssel -> 409; Zahlung fällt aus -> 503 mit ID, zweites Senden -> 201 mit derselben ID,
 *            eine Zeile, eine Zahlungssitzung; fehlender/kaputter Header -> 400; umsortierter Korb und Code mit
 *            Leerzeichen -> derselbe Hash. Gegenproben: ohne Hash-Vergleich gibt der andere Body 201 statt 409 (Demo
 *            rot); nacktes INSERT ohne ON CONFLICT läuft über den 23505-Zweig ebenfalls grün.
 *
 * Grenzen:   - Der Schlüssel ist global UNIQUE. Weil die Nutzer-ID im Hash steckt, bekommt ein anderer Nutzer mit
 *              demselben Schlüssel 409 und nie die fremde Bestellung. Bei Gästen (Nutzer-ID null) schützt nur, dass
 *              der Schlüssel zufällig und geheim ist: wer Schlüssel UND exakt denselben Inhalt kennt, bekäme die ID.
 *              Deshalb nie vorhersagbare Schlüssel (Zähler, Zeitstempel) annehmen, nur Zufall vom Client.
 *            - Nur Felder in den Hash, die die Bestellung fachlich ausmachen. Nichts, was sich bei der Wiederholung
 *              ändern darf (Zeit, Request-ID, Captcha-Token), sonst wird jede Wiederholung zu 409.
 *            - Preise kommen nicht in den Hash: sie liest der Server selbst. Ändert sich ein Preis zwischen erstem
 *              Versuch und Wiederholung, gilt die schon angelegte Bestellung mit dem alten Preis.
 *            - Wie lange Schlüssel aufbewahrt werden, legt der Betrieb fest. Hier hängen sie an der Bestellung.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import pg from "pg";

// ---------------------------------------------------------------- Typen und Prüfung

/** 8 bis 100 Zeichen, nur URL-sichere Zeichen. Eine UUID (36 Zeichen) passt. Länge = Spalte varchar(100). */
export const IDEM = /^[A-Za-z0-9_-]{8,100}$/;
export const MAX_MENGE = 99;
export const MAX_POSITIONEN = 20;

export type Wunsch = { produktId: string; menge: number };
export type CheckoutBody = { positionen: Wunsch[]; rabattcode?: string | null; email: string };

export class HttpFehler extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(status: number, code: string, details: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Gleicher Artikel zweimal im Korb = eine Position mit Summe. Sonst gäbe [a:1, a:1] einen anderen Hash als [a:2]. */
export function fasseZusammen(positionen: readonly Wunsch[]): Wunsch[] {
  const m = new Map<string, Wunsch>();
  for (const p of positionen) {
    const alt = m.get(p.produktId);
    m.set(p.produktId, alt ? { ...alt, menge: alt.menge + p.menge } : { ...p });
  }
  return [...m.values()];
}

export const normalisiereCode = (code: string): string => code.replace(/\s+/g, "").toUpperCase();

/** Body prüfen. Im Original macht das ein zod-Schema; hier von Hand, damit das Snippet nur pg braucht. */
export function pruefeBody(roh: unknown): CheckoutBody {
  const b = roh as Partial<CheckoutBody> | null;
  if (!b || typeof b !== "object" || !Array.isArray(b.positionen) || typeof b.email !== "string" || !b.email.includes("@")) {
    throw new HttpFehler(400, "ungueltig");
  }
  for (const p of b.positionen) {
    if (!p || typeof p.produktId !== "string" || !Number.isInteger(p.menge)) throw new HttpFehler(400, "ungueltig");
  }
  if (b.rabattcode != null && typeof b.rabattcode !== "string") throw new HttpFehler(400, "ungueltig");
  const positionen = fasseZusammen(b.positionen);
  if (positionen.length < 1 || positionen.length > MAX_POSITIONEN || positionen.some((p) => p.menge < 1 || p.menge > MAX_MENGE)) {
    throw new HttpFehler(400, "ungueltig");
  }
  return { positionen, rabattcode: b.rabattcode ?? null, email: b.email.trim() };
}

/**
 * Kanonischer Inhalts-Hash. Kurze, feste Schlüssel (p, r, e, u) und Arrays statt Objekte: JSON.stringify hält die
 * Reihenfolge der Eigenschaften so ein, wie sie hier stehen, also ist die Ausgabe für denselben Inhalt immer gleich.
 */
export function inhaltsHash(body: CheckoutBody, nutzerId: string | null): string {
  const p = fasseZusammen(body.positionen)
    .map((x) => [x.produktId, x.menge] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const kanonisch = JSON.stringify({ p, r: body.rabattcode ? normalisiereCode(body.rabattcode) : null, e: body.email.toLowerCase(), u: nutzerId });
  return createHash("sha256").update(kanonisch).digest("hex");
}

// ---------------------------------------------------------------- Datenbank

/** Zahlungsdienst (Port). Im Original Stripe Checkout; `referenz` dient dem Anbieter als eigener Idempotenz-Schlüssel. */
export interface Zahlung {
  starten(a: { betragCent: number; waehrung: string; referenz: string }): Promise<{ id: string; url: string }>;
}

export interface Deps {
  pool: pg.Pool;
  preise: ReadonlyMap<string, number>; // produktId -> Cent; im Original aus dem Katalog
  zahlung: Zahlung;
  /** Nur für Demo und Tests: läuft nach der erfolglosen Suche, vor dem Insert (erzwingt den parallelen Fall). */
  vorAnlegen?: () => Promise<void>;
  beobachte?: (e: "angelegt" | "verloren" | "vorhanden") => void;
}

class Verloren extends Error {}

interface Vorhanden { id: string; idem_hash: string; status: string; gesamt_cent: number; waehrung: string }

const finde = async (pool: pg.Pool, key: string): Promise<Vorhanden | undefined> =>
  (await pool.query<Vorhanden>("SELECT id, idem_hash, status, gesamt_cent, waehrung FROM bestellungen WHERE idem_schluessel = $1", [key])).rows[0];

async function legeAn(d: Deps, nutzerId: string | null, key: string, hash: string, body: CheckoutBody): Promise<string> {
  const c = await d.pool.connect();
  try {
    await c.query("BEGIN");
    const pos = body.positionen.map((p) => {
      const preis = d.preise.get(p.produktId);
      if (preis === undefined) throw new HttpFehler(400, "unbekanntes_produkt", { produktId: p.produktId });
      return { ...p, preis };
    });
    const gesamt = pos.reduce((a, p) => a + p.preis * p.menge, 0);
    // ON CONFLICT DO NOTHING statt nacktem INSERT: Läuft parallel ein Insert mit demselben Schlüssel, WARTET dieser
    // hier auf dessen Ende. Commit dort -> hier keine Zeile (Verloren); Rollback dort -> hier wird normal eingefügt.
    // Ein nacktes INSERT würfe stattdessen 23505 (unique_violation) und bräche die Transaktion ab; behandelt wird
    // das genauso: zurückrollen, Zeile des Gewinners lesen.
    const ins = await c.query<{ id: string }>(
      `INSERT INTO bestellungen (nutzer_id, gesamt_cent, waehrung, rabatt_code, idem_schluessel, idem_hash)
       VALUES ($1, $2, 'EUR', $3, $4, $5)
       ON CONFLICT (idem_schluessel) DO NOTHING RETURNING id`,
      [nutzerId, gesamt, body.rabattcode ? normalisiereCode(body.rabattcode) : null, key, hash],
    );
    const id = ins.rows[0]?.id;
    if (!id) throw new Verloren();
    for (const [i, p] of pos.entries()) {
      await c.query("INSERT INTO positionen (bestellung_id, position, produkt_id, menge, einzelpreis_cent) VALUES ($1, $2, $3, $4, $5)", [id, i + 1, p.produktId, p.menge, p.preis]);
    }
    await c.query("COMMIT");
    return id;
  } catch (e) {
    await c.query("ROLLBACK");
    // Falls jemand das ON CONFLICT entfernt: 23505 auf genau dieser Spalte heißt ebenfalls „verloren“.
    const pgf = e as { code?: string; constraint?: string };
    if (pgf.code === "23505" && pgf.constraint === "bestellungen_idem_schluessel_key") throw new Verloren();
    throw e;
  } finally {
    c.release();
  }
}

/** Zahlung starten. Fehler -> 503 mit ID; die Bestellung bleibt 'offen', derselbe Schlüssel startet sie erneut. */
async function zahlungFuer(d: Deps, b: Vorhanden): Promise<string> {
  let z: { id: string; url: string };
  try {
    z = await d.zahlung.starten({ betragCent: b.gesamt_cent, waehrung: b.waehrung.trim(), referenz: `bestellung-${b.id}` });
  } catch {
    throw new HttpFehler(503, "zahlung_nicht_gestartet", { id: b.id });
  }
  await d.pool.query("UPDATE bestellungen SET zahlung_id = $2, zahlung_url = $3 WHERE id = $1 AND (zahlung_id IS DISTINCT FROM $2 OR zahlung_url IS DISTINCT FROM $3)", [b.id, z.id, z.url]);
  return z.url;
}

/** Der Kern der Route. `rohKey` ist der Header-Wert (Node: string | string[] | undefined). */
export async function checkout(d: Deps, rohKey: unknown, rohBody: unknown, nutzerId: string | null): Promise<{ status: number; body: Record<string, unknown> }> {
  const key = typeof rohKey === "string" && IDEM.test(rohKey) ? rohKey : null;
  if (!key) throw new HttpFehler(400, "idempotency_key_fehlt", { hinweis: "Header Idempotency-Key: 8 bis 100 Zeichen A-Z a-z 0-9 _ -" });
  const body = pruefeBody(rohBody);
  const hash = inhaltsHash(body, nutzerId);

  let zeile = await finde(d.pool, key);
  if (zeile) d.beobachte?.("vorhanden");
  else {
    await d.vorAnlegen?.();
    try {
      await legeAn(d, nutzerId, key, hash, body);
      d.beobachte?.("angelegt");
    } catch (e) {
      if (!(e instanceof Verloren)) throw e;
      d.beobachte?.("verloren");
    }
    zeile = await finde(d.pool, key);
    if (!zeile) throw new Error("bestellung zum Schlüssel nicht lesbar");
  }
  if (zeile.idem_hash !== hash) throw new HttpFehler(409, "idempotency_key_wiederverwendet");
  const zahlungUrl = zeile.status === "offen" ? await zahlungFuer(d, zeile) : null;
  return { status: 201, body: { id: zeile.id, zahlungUrl } };
}

// ---------------------------------------------------------------- HTTP (node:http, ohne Framework)

async function leseJson(req: IncomingMessage, max = 64 * 1024): Promise<unknown> {
  let n = 0;
  const teile: Buffer[] = [];
  for await (const t of req as AsyncIterable<Buffer>) {
    n += t.length;
    if (n > max) throw new HttpFehler(413, "zu_gross");
    teile.push(t);
  }
  try { return JSON.parse(Buffer.concat(teile).toString("utf8")); } catch { throw new HttpFehler(400, "kein_json"); }
}

function sende(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(body));
}

/** `nutzerVon` liefert die angemeldete Nutzer-ID aus der Sitzung (hier vom Aufrufer, im Original vom Kernel). */
export function erstelleHandler(d: Deps, nutzerVon: (req: IncomingMessage) => string | null) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== "POST" || req.url !== "/api/checkout") return sende(res, 404, { fehler: "nicht_gefunden" });
      const r = await checkout(d, req.headers["idempotency-key"], await leseJson(req), nutzerVon(req));
      sende(res, r.status, r.body);
    } catch (e) {
      if (e instanceof HttpFehler) return sende(res, e.status, { fehler: e.code, ...e.details });
      sende(res, 500, { fehler: "intern" });
    }
  };
}

// ---------------------------------------------------------------- Client (Browser)

type Speicher = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KASSE = "kasse-idem";

/** Ein Schlüssel je Kassenvorgang: gleicher Inhalt -> gleicher Schlüssel; geänderter Inhalt -> neuer Schlüssel. */
export function holeSchluessel(sp: Speicher | null, inhalt: string, neu: () => string = () => crypto.randomUUID()): string {
  try {
    const alt = JSON.parse(sp?.getItem(KASSE) ?? "null") as { key?: string; inhalt?: string } | null;
    if (alt?.key && alt.inhalt === inhalt) return alt.key;
  } catch { /* kaputter Eintrag: neuer Schlüssel */ }
  const key = neu();
  try { sp?.setItem(KASSE, JSON.stringify({ key, inhalt })); } catch { /* ohne Speicher gilt der Schlüssel nur für diesen Versuch */ }
  return key;
}

/** Senden: Erfolg löscht den Schlüssel, 503 behält ihn (nächstes Senden setzt fort), 409 heißt „Inhalt geändert“. */
export async function bestelle(basis: string, body: CheckoutBody, sp: Speicher | null): Promise<{ status: number; daten: Record<string, unknown> }> {
  const key = holeSchluessel(sp, JSON.stringify(body));
  const r = await fetch(`${basis}/api/checkout`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body) });
  const daten = (await r.json()) as Record<string, unknown>;
  if (r.ok) sp?.removeItem(KASSE);
  return { status: r.status, daten };
}

// ---------------------------------------------------------------- Demo

/** Attrappe des Zahlungsdienstes: eine Sitzung je Referenz (wie ein Anbieter mit Idempotency-Key), Ausfall per Schalter. */
class FakeZahlung implements Zahlung {
  faelltAus = 0;
  readonly sitzungen = new Map<string, { id: string; url: string }>();
  async starten(a: { betragCent: number; waehrung: string; referenz: string }) {
    if (this.faelltAus > 0) { this.faelltAus--; throw new Error("Zahlungsdienst nicht erreichbar"); }
    let s = this.sitzungen.get(a.referenz);
    if (!s) { s = { id: `cs_${this.sitzungen.size + 1}`, url: `https://zahlung.example/${a.referenz}` }; this.sitzungen.set(a.referenz, s); }
    return s;
  }
}

class MiniSpeicher implements Speicher {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

/** Lässt `n` Aufrufer erst gemeinsam weiter: so stehen beide Anfragen nach der Suche, bevor eine einfügt. */
function schranke(n: number): () => Promise<void> {
  let warten: (() => void)[] = [];
  return () => new Promise<void>((weiter) => {
    warten.push(weiter);
    if (warten.length >= n) { for (const w of warten) w(); warten = []; }
  });
}

// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1. Alles passiert im Schema demo_idem, das am Ende gelöscht wird.
async function demo(): Promise<void> {
  const admin = new pg.Pool();
  await admin.query("CREATE SCHEMA IF NOT EXISTS demo_idem");
  const pool = new pg.Pool({ options: "-c search_path=demo_idem", max: 20 });
  const zahlung = new FakeZahlung();
  const ereignisse: string[] = [];
  const d: Deps = { pool, zahlung, preise: new Map([["tasse", 1800], ["teller", 2400], ["kanne", 5900]]), beobachte: (e) => ereignisse.push(e) };
  const server = createServer(erstelleHandler(d, (req) => (typeof req.headers["x-demo-nutzer"] === "string" ? req.headers["x-demo-nutzer"] : null)));
  try {
    const sql = readFileSync(fileURLToPath(new URL("./idempotency-key-header-mit-inhalts-hash.sql", import.meta.url)), "utf8");
    await pool.query(sql);
    await pool.query(sql); // zweimal einspielbar
    await pool.query("TRUNCATE bestellungen CASCADE");
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const basis = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (key: string | null, body: unknown, nutzer?: string) => {
      const h: Record<string, string> = { "content-type": "application/json" };
      if (key !== null) h["idempotency-key"] = key;
      if (nutzer) h["x-demo-nutzer"] = nutzer;
      const r = await fetch(`${basis}/api/checkout`, { method: "POST", headers: h, body: JSON.stringify(body) });
      return { status: r.status, daten: (await r.json()) as Record<string, unknown> };
    };
    const zeilen = async (key: string) => Number((await pool.query("SELECT count(*) FROM bestellungen WHERE idem_schluessel = $1", [key])).rows[0].count);
    const korb: CheckoutBody = { positionen: [{ produktId: "tasse", menge: 2 }, { produktId: "kanne", menge: 1 }], rabattcode: "sommer 10", email: "a@example.org" };

    // 1. Derselbe Schlüssel zweimal parallel; beide stehen nach der Suche, bevor eine einfügt (Verlierer-Pfad).
    const k1 = randomUUID();
    d.vorAnlegen = schranke(2);
    const [a, b] = await Promise.all([post(k1, korb, "u1"), post(k1, korb, "u1")]);
    d.vorAnlegen = undefined;
    assert.equal(a.status, 201); assert.equal(b.status, 201);
    assert.equal(a.daten.id, b.daten.id, "beide Antworten nennen dieselbe Bestellung");
    assert.equal(await zeilen(k1), 1);
    assert.deepEqual(ereignisse.filter((e) => e !== "vorhanden").sort(), ["angelegt", "verloren"]);
    const positionen = Number((await pool.query("SELECT count(*) FROM positionen WHERE bestellung_id = $1", [a.daten.id])).rows[0].count);
    assert.equal(positionen, 2, "der Verlierer hat keine Positionen dazugeschrieben (ROLLBACK)");

    // 1b. Zehn parallel ohne Erzwingen: weiter genau eine Zeile.
    const k1b = randomUUID();
    const zehn = await Promise.all(Array.from({ length: 10 }, () => post(k1b, korb)));
    assert.ok(zehn.every((r) => r.status === 201 && r.daten.id === zehn[0]!.daten.id));
    assert.equal(await zeilen(k1b), 1);

    // 2. Derselbe Schlüssel mit anderem Body -> 409; mit anderem Nutzer -> 409 (nie die fremde Bestellung).
    const anders = await post(k1, { ...korb, positionen: [{ produktId: "tasse", menge: 3 }] }, "u1");
    assert.equal(anders.status, 409); assert.equal(anders.daten.fehler, "idempotency_key_wiederverwendet");
    const fremd = await post(k1, korb, "u2");
    assert.equal(fremd.status, 409); assert.equal(fremd.daten.id, undefined);

    // 3. Kanonisch: umsortiert, aufgeteilt, Code mit anderen Leerzeichen/Großschreibung -> selber Hash, also 201 mit derselben ID.
    const umsortiert = { positionen: [{ produktId: "kanne", menge: 1 }, { produktId: "tasse", menge: 1 }, { produktId: "tasse", menge: 1 }], rabattcode: "SOMMER10", email: "A@example.org" };
    assert.equal(inhaltsHash(pruefeBody(umsortiert), "u1"), inhaltsHash(pruefeBody(korb), "u1"));
    const wieder = await post(k1, umsortiert, "u1");
    assert.equal(wieder.status, 201); assert.equal(wieder.daten.id, a.daten.id);
    assert.notEqual(inhaltsHash(pruefeBody(korb), "u1"), inhaltsHash(pruefeBody(korb), null), "Nutzer-ID gehört in den Hash");

    // 4. Zahlung fällt aus: 503 mit ID, Client behält den Schlüssel, zweites Senden setzt fort (gleiche ID, eine Zeile).
    const sp = new MiniSpeicher();
    const korb2: CheckoutBody = { positionen: [{ produktId: "teller", menge: 4 }], email: "b@example.org" };
    zahlung.faelltAus = 1;
    const aus = await bestelle(basis, korb2, sp);
    assert.equal(aus.status, 503); assert.equal(aus.daten.fehler, "zahlung_nicht_gestartet");
    const k4 = JSON.parse(sp.getItem(KASSE)!).key as string;
    assert.equal(await zeilen(k4), 1, "die Bestellung ist trotz 503 angelegt");
    const weiter = await bestelle(basis, korb2, sp);
    assert.equal(weiter.status, 201); assert.equal(weiter.daten.id, aus.daten.id);
    assert.equal(await zeilen(k4), 1);
    assert.equal(sp.getItem(KASSE), null, "nach Erfolg ist der Schlüssel weg");
    assert.equal(zahlung.sitzungen.size, 3, "je Bestellung eine Zahlungssitzung (k1, k1b, k4)");
    const z = (await pool.query("SELECT zahlung_id FROM bestellungen WHERE idem_schluessel = $1", [k4])).rows[0];
    assert.match(z.zahlung_id, /^cs_/);

    // 5. Kaputte Header -> 400, ohne etwas anzulegen.
    assert.equal((await post(null, korb)).status, 400);
    assert.equal((await post("kurz", korb)).status, 400);
    assert.equal((await post("a".repeat(101), korb)).status, 400);
    assert.equal((await post("../../etc/passwd", korb)).status, 400);

    // Gegenprobe: gleicher Inhalt mit NEUEM Schlüssel ist eine neue Bestellung. Der Schlüssel benennt den Vorgang,
    // nicht der Inhalt; deshalb hält der Client ihn je Vorgang in sessionStorage fest.
    const neu = await post(randomUUID(), korb, "u1");
    assert.equal(neu.status, 201); assert.notEqual(neu.daten.id, a.daten.id);
    assert.equal(Number((await pool.query("SELECT count(*) FROM bestellungen")).rows[0].count), 4);

    console.log("ok: parallel eine Zeile, anderer Inhalt 409, 503 setzt mit derselben ID fort, kaputte Header 400");
  } finally {
    server.close();
    await pool.query("DROP SCHEMA demo_idem CASCADE");
    await pool.end();
    await admin.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === "1") {
  await demo();
}
