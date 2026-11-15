/*
 * Lastabwurf: 503 statt Warteschlange bei Überlast (Node/Express/NestJS-Middleware)
 *
 * Wozu:      Ohne Abwurf kippt eine Node-Instanz bei Überlast: Requests stauen sich, der Proxy gibt nach
 *            seinem Timeout auf (504), Node arbeitet die verwaisten Requests trotzdem ab. Die CPU geht an
 *            Clients, die längst weg sind, und der Stau löst sich nie auf. Die Middleware antwortet über
 *            der Grenze sofort mit 503 + Retry-After; das kostet fast nichts und der Client darf gleich wiederkommen.
 * Ablauf:    1. Middleware sitzt ganz vorne (vor Guards, JWT, DB).
 *            2. /health und /ready immer durchlassen (sonst wirft der Orchestrator die Instanz raus).
 *            3. Deadline: Der Proxy stempelt X-Request-Start ("t=<sek.ms>"). Hat der Request schon länger
 *               gewartet als erlaubt, wartet vermutlich niemand mehr auf die Antwort -> 503.
 *            4. In-Flight: laufende Requests zählen; an der Grenze -> 503, sonst hochzählen und beim
 *               Schließen der Verbindung herunterzählen.
 * Herkunft:  YourBrand: backend/src/common/load-shed/load-shed.middleware.ts
 *            (nginx-Seite: lastabwurf-503.conf, gunicorn-Variante: lastabwurf-503.gunicorn.py)
 * Braucht:   nichts (nur node:http; Signatur passt 1:1 auf Express/NestJS). Geprüft mit Node 22.
 * Starten:   node lastabwurf-503.nestjs.ts
 * Geprüft:   ja, am 2026-11-15 mit `node lastabwurf-503.nestjs.ts` und `tsc --noEmit --strict`
 *
 * Einbau in NestJS (main.ts), vor allem anderen:
 *     app.use(loadShed({ maxInFlight: Number(process.env.GATE_INFLIGHT) || 0,
 *                        deadlineMs:  Number(process.env.REQUEST_DEADLINE_MS) || 0 }));
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface LoadShedOptions {
    /** max. gleichzeitige Requests je Instanz; 0 = aus. Grenzen per Env setzen, damit man sie ohne Deploy dreht. */
    maxInFlight: number;
    /** max. Wartezeit seit dem Proxy-Stempel in ms; 0 = aus. Muss kleiner sein als das Proxy-Timeout. */
    deadlineMs: number;
    /** Pfade, die nie abgeworfen werden. */
    exempt?: string[];
    /** Uhr, nur für Tests austauschbar. */
    now?: () => number;
}

type Next = () => void;

export function loadShed(opts: LoadShedOptions) {
    const exempt = new Set(opts.exempt ?? ['/health', '/ready']);
    const now = opts.now ?? Date.now;
    // Ein Zähler pro Prozess reicht: Node ist einthreadig. Bei mehreren Instanzen gilt die Grenze je Instanz.
    let inFlight = 0;

    const reject = (res: ServerResponse, reason: string) => {
        // Retry-After sagt Client und Proxy, dass es sich lohnt, gleich wiederzukommen (kein Dauerfehler).
        res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
        res.end(JSON.stringify({ statusCode: 503, message: `overloaded (${reason})` }));
    };

    const middleware = (req: IncomingMessage, res: ServerResponse, next: Next) => {
        const path = (req.url ?? '/').split('?')[0];
        if (exempt.has(path)) return next();

        if (opts.deadlineMs) {
            // nginx schreibt "t=1731672000.123" (Sekunden mit Millisekunden). Fehlt der Header
            // (direkter Aufruf ohne Proxy), wird nicht abgeworfen.
            const start = /t=(\d+(?:\.\d+)?)/.exec(String(req.headers['x-request-start'] ?? ''));
            if (start && now() - Number(start[1]) * 1000 > opts.deadlineMs) return reject(res, 'deadline');
        }
        if (opts.maxInFlight) {
            if (inFlight >= opts.maxInFlight) return reject(res, 'inflight');
            inFlight++;
            // 'close', nicht 'finish': 'finish' kommt nicht, wenn der Client mittendrin abbricht.
            // Dann würde der Zähler nie sinken und die Instanz irgendwann alles abwerfen.
            res.once('close', () => { inFlight--; });
        }
        next();
    };
    return Object.assign(middleware, { inFlight: () => inFlight });
}

// ---------------------------------------------------------------------------------------------
// Demo: Server mit langsamem Handler, Grenze 2. Fünf gleichzeitige Requests -> 2x 200, 3x 503.
// ---------------------------------------------------------------------------------------------
async function demo() {
    const shed = loadShed({ maxInFlight: 2, deadlineMs: 1500 });
    const server = createServer((req, res) => {
        shed(req, res, () => {
            const delay = req.url === '/health' ? 0 : 150;
            setTimeout(() => res.end('ok'), delay);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // 1. In-Flight-Grenze
    const results = await Promise.all(Array.from({ length: 5 }, () => fetch(`${base}/work`)));
    const codes = results.map((r) => r.status).sort();
    assert.deepEqual(codes, [200, 200, 503, 503, 503]);
    assert.equal(results.find((r) => r.status === 503)?.headers.get('retry-after'), '1');

    // 2. /health kommt auch bei voller Instanz durch
    const busy = [fetch(`${base}/work`), fetch(`${base}/work`)];
    await new Promise((r) => setTimeout(r, 30));
    assert.equal((await fetch(`${base}/health`)).status, 200);
    await Promise.all(busy);

    // 3. Zähler ist nach allen Antworten wieder bei 0 (sonst Leck)
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(shed.inFlight(), 0);

    // 4. Deadline: Stempel 5 s in der Vergangenheit -> abgeworfen; frischer Stempel -> durchgelassen
    const stamp = (agoMs: number) => ({ 'X-Request-Start': `t=${((Date.now() - agoMs) / 1000).toFixed(3)}` });
    assert.equal((await fetch(`${base}/work`, { headers: stamp(5000) })).status, 503);
    assert.equal((await fetch(`${base}/work`, { headers: stamp(10) })).status, 200);

    server.close();
    console.log('ok: 2 von 5 bedient, 3 abgeworfen; /health frei; Deadline greift');
}

demo().catch((err) => { console.error(err); process.exit(1); });
