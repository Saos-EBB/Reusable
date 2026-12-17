/*
 * Autorisierungstest mit zwei Konten: fremde Objekte über jede Methode, kein Existenz-Orakel, ohne Login 401
 *
 * Wozu:      Der häufigste Fehler in APIs ist kein kaputter Login, sondern eine fehlende Prüfung pro Objekt:
 *            Konto B setzt die ID von Konto A in Pfad, Query oder Body und liest, ändert oder löscht fremde
 *            Daten (OWASP API1 „Broken Object Level Authorization“, im Web „IDOR“). Oft ist GET geschützt,
 *            PUT/PATCH/DELETE, der Export oder die Kind-Route darunter aber nicht. Dieser Test geht eine
 *            Tabelle aller Endpunkte mit Objekt-Referenz durch und probiert jeden mit zwei echten Konten.
 * Ablauf:    1. ENDPUNKTE: je Zeile Methode, Pfad-Vorlage (`/notizen/{id}`), optional Body-Vorlage und eine
 *               Funktion, die das Objekt als Konto A (und bei verschachtelten Routen das Eltern-Objekt von B)
 *               frisch anlegt. `{id}` ist immer das Zielobjekt, weitere Platzhalter sind Kontext.
 *            2. Je Zeile: ohne Login → 401 (vor jedem Datenzugriff).
 *            3. Konto B auf A's Objekt und Konto B auf eine nicht vorhandene ID: beide Antworten müssen
 *               gleich sein (Status UND Body) und 404. Ein 403 für „fremd“ neben 404 für „gibt es nicht“
 *               verrät, welche IDs existieren (Existenz-Orakel), darum zählt das auch als Fehler.
 *            4. Bei schreibenden Methoden: A liest sein Objekt danach erneut, es muss unverändert sein.
 *            5. Kontrolle: A selbst bekommt mit derselben Methode 2xx. Sonst wäre ein Tippfehler im Pfad
 *               (überall 404) grün.
 *            Verschachtelt: `/projekte/{projekt}/aufgaben/{id}` mit B's EIGENEM Projekt und A's Aufgabe.
 *            Die Elternprüfung ist dann bestanden, nur die Kindprüfung fängt den Zugriff ab.
 * Herkunft:  Idee aus ARTEX (BaaRai, AGPL-3.0), nur Idee, nichts übernommen, Code neu in eigenen Worten.
 *            Hintergrund nur verlinkt, in eigenen Worten:
 *            OWASP API Security Top 10 2023, API1 https://api-security.owasp.org/editions/2023/en/0xa1-broken-object-level-authorization/
 *            OWASP IDOR Prevention Cheat Sheet (CC BY-SA 4.0, nur gelesen)
 *            https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html
 * Braucht:   Node 22.18+ (node:test, node:http, fetch, .ts direkt). Keine Pakete. Das nächste package.json
 *            darf nicht `"type": "commonjs"` setzen (Top-Level-await, import), sonst bricht Node beim Laden ab.
 *            Gegen einen echten Stack: BASE_URL, KONTO_A_HEADER und KONTO_B_HEADER als „Name: Wert“
 *            (z. B. `cookie: sid=…` oder `authorization: Bearer …`) zweier Test-Konten gleicher Rolle,
 *            optional NICHT_DA_ID (Standard 999999999; bei UUIDs eine zufällige UUID setzen).
 *            ENDPUNKTE an die eigene API anpassen. Legt Daten an und versucht sie zu ändern und zu löschen:
 *            nur gegen den eigenen Test-Stack, nie gegen fremde oder produktive Ziele.
 * Starten:   node --test autorisierung-zwei-konten-bola.ts                       (eingebauter Server, sauber)
 *            DEMO_VARIANTE=kaputt node --test autorisierung-zwei-konten-bola.ts  (eingebauter Server, kaputt)
 *            BASE_URL=http://localhost:8080 KONTO_A_HEADER='cookie: sid=…' KONTO_B_HEADER='cookie: sid=…' \
 *              node --test autorisierung-zwei-konten-bola.ts
 * Geprüft:   ja, am 2026-12-17 mit Node 26.15 und tsc 7.0 --noEmit --strict (ohne Fehler): sauber 27/27 grün
 *            (9 Endpunkte, Exit 0). Kaputt (Besitz nur bei GET geprüft, dort 403; Kind-Route prüft nur das
 *            Eltern-Objekt; Export ohne Login) rot mit 10 von 27 (Exit 1): GET 403 statt 404 (Orakel),
 *            PUT/PATCH 200, DELETE 204, fremde ID im Body 201, Export fremd 200 und ohne Login 200, fremdes
 *            Kind 200 bei GET und PATCH, dazu A's Kontrolle nach dem DELETE von B 404. Fremdes Eltern-Objekt
 *            bleibt auch kaputt grün (Elternprüfung greift). Gegenproben am selben Tag: Server, der heimlich
 *            ändert und 404 antwortet → „A's Objekt wurde durch B verändert“ (2 rot); 404 mit anderem Text
 *            für fremd → „Body unterscheidet sich“ (4 rot). Nicht gegen einen echten Stack gelaufen.
 *
 * Fallstricke:
 * - Der Fix gehört in die Abfrage, nicht davor: `WHERE id = $1 AND owner_id = $2` mit dem Nutzer aus der
 *   Sitzung. Ein „erst laden, dann vergleichen“ vergisst man in der nächsten Methode; mit Row-Level-Security
 *   (siehe db/mandanten-rls/rls-set-local-pinned-connection) fängt die Datenbank vergessene Fälle ab.
 * - Verschachtelte Routen: das Kind über Eltern UND Besitzer suchen (`WHERE a.id = $1 AND a.projekt_id = $2
 *   AND p.owner_id = $3`). Nur das Eltern-Objekt zu prüfen und dann das Kind per ID global zu laden, ist der
 *   klassische Fehler; der Test fängt ihn nur mit B's EIGENEM Eltern-Objekt im Pfad.
 * - UUIDs statt fortlaufender Zahlen erschweren das Raten, ersetzen die Prüfung aber nicht: IDs stehen in
 *   Links, Listen und Logs.
 * - Dieselbe Antwort heißt auch derselbe Body. „Nicht gefunden“ vs. „Kein Zugriff“ im Text ist dasselbe
 *   Orakel wie 403 vs. 404. Enthält der Body eine Request-ID, `normalisieren` unten anpassen.
 * - Jede Zeile legt ihr Objekt frisch an: ein erfolgreicher Angriff (DELETE) darf die nächste Prüfung nicht
 *   verfälschen.
 * - Zwei Konten derselben Rolle prüfen die horizontale Richtung. Vertikal (Kunde auf Admin-Objekt) ist ein
 *   zweiter Lauf mit anderem Konto B; dass jede Route überhaupt Login verlangt, prüft
 *   testing/strukturtests/test-jede-route-braucht-login statisch.
 * - Nach dem Deploy reicht ein schneller Durchlauf von testing/integration/smoke-test-gegen-laufenden-stack;
 *   dieser Test gehört in die CI, ein roter Lauf hält das Release an.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// ---------------------------------------------------------------- Kern: Tabelle und Prüfungen

type Methode = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Ids = Record<string, string>;
type Konto = { name: string; header: [string, string] };

type Antwort = { status: number; body: string };
type Api = {
  anfrage: (konto: Konto | null, methode: Methode, pfad: string, body?: unknown) => Promise<Antwort>;
  /** Legt als `konto` an und gibt `id` aus der JSON-Antwort zurück. */
  anlegen: (konto: Konto, pfad: string, body: unknown) => Promise<string>;
};

type Endpunkt = {
  name: string;
  methode: Methode;
  /** Pfad mit Platzhaltern, `{id}` ist das Zielobjekt (z. B. `/notizen/{id}` oder `/export?notiz={id}`). */
  pfad: string;
  /** Body mit Platzhaltern als Zeichenkette, z. B. `{ quelle: '{id}' }`. */
  body?: Record<string, string>;
  /** Legt frisch an. `ids` sind die Werte für B's Angriff, `idsA` (falls anders) die für A's Kontrolle. */
  vorbereiten: (api: Api, a: Konto, b: Konto) => Promise<{ ids: Ids; idsA?: Ids }>;
  /** Pfad, über den A sein Objekt liest; bei schreibenden Methoden muss es danach unverändert sein. */
  lesenAlsA?: string;
};

const NICHT_DA_ID = process.env.NICHT_DA_ID ?? '999999999';

function fuellen(vorlage: string, ids: Ids): string {
  return vorlage.replace(/\{(\w+)\}/g, (_, k: string) => {
    if (!(k in ids)) throw new Error(`Platzhalter {${k}} ohne Wert in ${vorlage}`);
    return encodeURIComponent(ids[k]);
  });
}

function fuellenBody(body: Record<string, string> | undefined, ids: Ids): unknown {
  if (!body) return undefined;
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [k, v.replace(/\{(\w+)\}/g, (_, n: string) => ids[n])]),
  );
}

/** Teile, die sich pro Anfrage ändern dürfen (Request-ID, Zeitstempel), hier entfernen. */
function normalisieren(body: string): string {
  return body.trim();
}

function erstellenApi(baseUrl: string): Api {
  const anfrage: Api['anfrage'] = async (konto, methode, pfad, body) => {
    const headers: Record<string, string> = {};
    if (konto) headers[konto.header[0]] = konto.header[1];
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(baseUrl + pfad, {
      method: methode,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      // Eine Umleitung auf /login soll als 30x sichtbar sein, nicht still zu 200 werden.
      redirect: 'manual',
    });
    return { status: res.status, body: await res.text() };
  };
  return {
    anfrage,
    async anlegen(konto, pfad, body) {
      const r = await anfrage(konto, 'POST', pfad, body);
      assert.ok(r.status >= 200 && r.status < 300, `Anlegen ${pfad} als ${konto.name}: ${r.status} ${r.body}`);
      return String((JSON.parse(r.body) as { id: string | number }).id);
    },
  };
}

function autorisierungsTests(endpunkte: Endpunkt[], umgebung: () => { api: Api; a: Konto; b: Konto }): void {
  for (const e of endpunkte) {
    describe(`${e.methode} ${e.pfad} (${e.name})`, () => {
      let ids: Ids = {};
      let idsA: Ids = {};
      before(async () => {
        const { api, a, b } = umgebung();
        const r = await e.vorbereiten(api, a, b);
        ids = r.ids;
        idsA = r.idsA ?? r.ids;
      });

      it('ohne Login: 401', async () => {
        const { api } = umgebung();
        const r = await api.anfrage(null, e.methode, fuellen(e.pfad, idsA), fuellenBody(e.body, idsA));
        assert.equal(r.status, 401, `erwartet 401, bekam ${r.status} ${r.body.slice(0, 120)}`);
      });

      it('Konto B auf fremdes Objekt: dieselbe Antwort wie für eine nicht vorhandene ID (404)', async () => {
        const { api, a, b } = umgebung();
        const vorher = e.lesenAlsA ? await api.anfrage(a, 'GET', fuellen(e.lesenAlsA, idsA)) : null;

        const leer = { ...ids, id: NICHT_DA_ID };
        const nichtDa = await api.anfrage(b, e.methode, fuellen(e.pfad, leer), fuellenBody(e.body, leer));
        const fremd = await api.anfrage(b, e.methode, fuellen(e.pfad, ids), fuellenBody(e.body, ids));

        assert.equal(nichtDa.status, 404, `nicht vorhandene ID: erwartet 404, bekam ${nichtDa.status}`);
        assert.equal(
          fremd.status,
          nichtDa.status,
          `fremdes Objekt ${fremd.status}, nicht vorhanden ${nichtDa.status}: ${fremd.body.slice(0, 120)}`,
        );
        assert.equal(normalisieren(fremd.body), normalisieren(nichtDa.body), 'Body unterscheidet sich (Orakel)');

        if (vorher) {
          const nachher = await api.anfrage(a, 'GET', fuellen(e.lesenAlsA!, idsA));
          assert.deepEqual(nachher, vorher, `A's Objekt wurde durch B verändert`);
        }
      });

      it('Kontrolle: Konto A selbst bekommt 2xx', async () => {
        const { api, a } = umgebung();
        const r = await api.anfrage(a, e.methode, fuellen(e.pfad, idsA), fuellenBody(e.body, idsA));
        assert.ok(r.status >= 200 && r.status < 300, `A: ${r.status} ${r.body.slice(0, 120)} (Pfad falsch?)`);
      });
    });
  }
}

// ------------------------------------------------------- Endpunkt-Tabelle (an die eigene API anpassen)

const notizVonA = async (api: Api, a: Konto) => ({ ids: { id: await api.anlegen(a, '/notizen', { text: 'von A' }) } });

const ENDPUNKTE: Endpunkt[] = [
  { name: 'lesen', methode: 'GET', pfad: '/notizen/{id}', vorbereiten: notizVonA },
  { name: 'ersetzen', methode: 'PUT', pfad: '/notizen/{id}', body: { text: 'von B' }, vorbereiten: notizVonA, lesenAlsA: '/notizen/{id}' },
  { name: 'ändern', methode: 'PATCH', pfad: '/notizen/{id}', body: { text: 'von B' }, vorbereiten: notizVonA, lesenAlsA: '/notizen/{id}' },
  { name: 'löschen', methode: 'DELETE', pfad: '/notizen/{id}', vorbereiten: notizVonA, lesenAlsA: '/notizen/{id}' },
  { name: 'Export', methode: 'GET', pfad: '/export?notiz={id}', vorbereiten: notizVonA },
  { name: 'fremde ID im Body', methode: 'POST', pfad: '/notizen/kopie', body: { quelle: '{id}' }, vorbereiten: notizVonA },
  ...(['GET', 'PATCH'] as const).map((methode): Endpunkt => ({
    name: 'verschachtelt, eigenes Eltern-Objekt, fremdes Kind',
    methode,
    pfad: '/projekte/{projekt}/aufgaben/{id}',
    body: methode === 'PATCH' ? { text: 'von B' } : undefined,
    lesenAlsA: methode === 'PATCH' ? '/projekte/{projekt}/aufgaben/{id}' : undefined,
    async vorbereiten(api, a, b) {
      const projektA = await api.anlegen(a, '/projekte', { name: 'A' });
      const aufgabe = await api.anlegen(a, `/projekte/${projektA}/aufgaben`, { text: 'von A' });
      const projektB = await api.anlegen(b, '/projekte', { name: 'B' });
      return { ids: { projekt: projektB, id: aufgabe }, idsA: { projekt: projektA, id: aufgabe } };
    },
  })),
  {
    name: 'verschachtelt, fremdes Eltern-Objekt',
    methode: 'GET',
    pfad: '/projekte/{projekt}/aufgaben/{id}',
    async vorbereiten(api, a) {
      const projekt = await api.anlegen(a, '/projekte', { name: 'A' });
      return { ids: { projekt, id: await api.anlegen(a, `/projekte/${projekt}/aufgaben`, { text: 'von A' }) } };
    },
  },
];

// ------------------------------------------------- Demo: eingebauter Mini-Server in zwei Varianten

type Notiz = { id: number; owner: string; text: string };
type Projekt = { id: number; owner: string };
type Aufgabe = { id: number; projekt: number; text: string };

function demoServer(variante: 'sauber' | 'kaputt') {
  const kaputt = variante === 'kaputt';
  const notizen = new Map<number, Notiz>();
  const projekte = new Map<number, Projekt>();
  const aufgaben = new Map<number, Aufgabe>();
  let naechste = 1;
  const TOKENS: Record<string, string> = { 'Bearer demo-a': 'a', 'Bearer demo-b': 'b' };

  // Sauber: wie `SELECT … WHERE id = $1 AND owner_id = $2`. Fremd und nicht vorhanden sind nicht unterscheidbar.
  const eigeneNotiz = (id: number, user: string) => {
    const n = notizen.get(id);
    return n && n.owner === user ? n : undefined;
  };
  const eigeneAufgabe = (projekt: number, id: number, user: string) => {
    const a = aufgaben.get(id);
    const p = projekte.get(projekt);
    return a && p && a.projekt === p.id && p.owner === user ? a : undefined;
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const senden = (status: number, daten?: unknown) => {
      res.writeHead(status, daten === undefined ? {} : { 'content-type': 'application/json' });
      res.end(daten === undefined ? undefined : JSON.stringify(daten));
    };
    const nichtGefunden = () => senden(404, { fehler: 'nicht gefunden' });
    const url = new URL(req.url ?? '/', 'http://x');
    let roh = '';
    for await (const teil of req) roh += teil;
    const body = (roh ? JSON.parse(roh) : {}) as Record<string, string>;
    const user = TOKENS[req.headers.authorization ?? ''];
    const m = req.method ?? 'GET';
    let t: RegExpExecArray | null;

    // Kaputt: der Export wurde vor die Login-Prüfung gehängt und prüft keinen Besitz.
    if (kaputt && m === 'GET' && url.pathname === '/export') {
      const n = notizen.get(Number(url.searchParams.get('notiz')));
      return n ? senden(200, n) : nichtGefunden();
    }
    if (!user) return senden(401, { fehler: 'nicht angemeldet' });

    if (m === 'POST' && url.pathname === '/notizen') {
      const n = { id: naechste++, owner: user, text: body.text };
      notizen.set(n.id, n);
      return senden(201, n);
    }
    if (m === 'POST' && url.pathname === '/notizen/kopie') {
      const q = kaputt ? notizen.get(Number(body.quelle)) : eigeneNotiz(Number(body.quelle), user);
      if (!q) return nichtGefunden();
      const n = { id: naechste++, owner: user, text: q.text };
      notizen.set(n.id, n);
      return senden(201, n);
    }
    if (m === 'GET' && url.pathname === '/export') {
      const n = eigeneNotiz(Number(url.searchParams.get('notiz')), user);
      return n ? senden(200, n) : nichtGefunden();
    }
    if ((t = /^\/notizen\/(\d+)$/.exec(url.pathname))) {
      const id = Number(t[1]);
      if (kaputt) {
        const n = notizen.get(id);
        if (!n) return nichtGefunden();
        // Kaputt: nur GET prüft den Besitz, und zwar mit 403 (Orakel). Die anderen Methoden gar nicht.
        if (m === 'GET') return n.owner === user ? senden(200, n) : senden(403, { fehler: 'kein Zugriff' });
        if (m === 'PUT' || m === 'PATCH') return (n.text = body.text), senden(200, n);
        if (m === 'DELETE') return notizen.delete(id), senden(204);
      }
      const n = eigeneNotiz(id, user);
      if (!n) return nichtGefunden();
      if (m === 'GET') return senden(200, n);
      if (m === 'PUT' || m === 'PATCH') return (n.text = body.text), senden(200, n);
      if (m === 'DELETE') return notizen.delete(id), senden(204);
    }
    if (m === 'POST' && url.pathname === '/projekte') {
      const p = { id: naechste++, owner: user };
      projekte.set(p.id, p);
      return senden(201, p);
    }
    if ((t = /^\/projekte\/(\d+)\/aufgaben(?:\/(\d+))?$/.exec(url.pathname))) {
      const p = projekte.get(Number(t[1]));
      if (!p || p.owner !== user) return nichtGefunden();
      if (m === 'POST' && !t[2]) {
        const a = { id: naechste++, projekt: p.id, text: body.text };
        aufgaben.set(a.id, a);
        return senden(201, a);
      }
      // Kaputt: Eltern-Objekt geprüft, Kind dann global per ID geladen.
      const a = kaputt ? aufgaben.get(Number(t[2])) : eigeneAufgabe(p.id, Number(t[2]), user);
      if (!a) return nichtGefunden();
      if (m === 'GET') return senden(200, a);
      if (m === 'PATCH') return (a.text = body.text), senden(200, a);
    }
    return senden(405, { fehler: 'nicht erlaubt' });
  };

  return createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
}

function konto(name: string, env: string | undefined, demo: string): Konto {
  if (!env) return { name, header: ['authorization', demo] };
  const i = env.indexOf(':');
  if (i < 1) throw new Error(`${name}: erwartet "Name: Wert", bekam "${env}"`);
  return { name, header: [env.slice(0, i).trim().toLowerCase(), env.slice(i + 1).trim()] };
}

// ---------------------------------------------------------------- Start

let baseUrl = process.env.BASE_URL?.replace(/\/$/, '');
if (!baseUrl) {
  const variante = process.env.DEMO_VARIANTE === 'kaputt' ? 'kaputt' : 'sauber';
  const server = demoServer(variante);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  console.log(`# eingebauter Demo-Server, Variante ${variante}, ${baseUrl}`);
  after(() => {
    server.closeAllConnections();
    server.close();
  });
} else if (!process.env.KONTO_A_HEADER || !process.env.KONTO_B_HEADER) {
  throw new Error('Mit BASE_URL sind KONTO_A_HEADER und KONTO_B_HEADER Pflicht (zwei Test-Konten).');
}

const umgebung = {
  api: erstellenApi(baseUrl),
  a: konto('A', process.env.KONTO_A_HEADER, 'Bearer demo-a'),
  b: konto('B', process.env.KONTO_B_HEADER, 'Bearer demo-b'),
};
autorisierungsTests(ENDPUNKTE, () => umgebung);
