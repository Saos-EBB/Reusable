/*
Lokale Console über alle Mandanten als einzelnes Node-Skript

Wozu:      Ein Produkt läuft mehrfach (ein Ordner `tenants/<slug>/tenant.json` + eigene Datenbank pro Mandant).
           Statt in jedes Backend einen Admin-Endpunkt samt Token zu bauen, läuft auf dem Entwickler-Rechner
           EIN kleines Skript: HTTP-Server ohne Framework, liest die Konfig-Dateien, fragt die Datenbanken
           direkt ab, schreibt geänderte Konfig zurück und startet den Stack neu.
Ablauf:    1. Mandanten = Unterordner mit tenant.json (der Ordnername ist der Slug).
           2. GET  /api/tenants               -> Konfig + Validierungsfehler + läuft/läuft nicht
           3. GET  /api/tenants/<slug>/stats  -> Kennzahlen direkt aus der Mandanten-DB
           4. POST /api/tenants/<slug>/save   -> validieren (derselbe Validator wie im Backend), atomar schreiben
           5. POST /api/tenants/<slug>/restart-> `docker restart <container>`
           6. GET  /                          -> die HTML-Seite daneben (mandanten-console-lokal.html)
Herkunft:  YourBrand: backend/src/console/server.ts, backend/src/modules/core/admin/dashboard-stats.query.ts,
           backend/src/modules/core/admin/dashboard-analytics.query.ts (Kopf), backend/docs/architecture.md
           (Entscheidung 2026-10-07), docs/console-uebergabe.md
Braucht:   Node >= 22.18. Echter Betrieb: `pg` (geprüft mit 8) und die Docker-CLI. Die Demo braucht nichts.
Starten:   Demo mit Prüfungen:   node mandanten-console-lokal.ts --demo
           Demo zum Anschauen:   node mandanten-console-lokal.ts --demo --keep    (bleibt auf http://127.0.0.1:3099)
           Echt:                 TENANTS_DIR=./tenants DATABASE_URL_TEMPLATE='postgres://user@localhost/app_{slug}' \
                                 node mandanten-console-lokal.ts
Geprüft:   ja, am 2026-11-16 mit `node mandanten-console-lokal.ts --demo` (Dateien, Validierung, Routen, Host-Sperre).
           Die Zweige mit pg und `docker` sind nur vom Typ-Check erfasst, nicht ausgeführt.

Warum so:
- Läuft auf dem Host und nicht im Container, weil es in `tenants/` schreiben und `docker` aufrufen muss.
- Nur an 127.0.0.1 gebunden, deshalb ohne Login. ABER: "nur lokal" schützt nicht vor dem eigenen Browser.
  Jede fremde Webseite kann Anfragen an http://127.0.0.1:3099 schicken. Darum unten `isLocalRequest()`.
- Die Statistik-Abfragen sind Funktionen, die einen `rows`-Callback bekommen. So nutzt das Backend sie mit
  seinem ORM und die Console mit einem nackten pg-Client: eine Stelle für das SQL, zwei Aufrufer.
*/
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

const run = promisify(execFile);

// ---------- Geteilter Code (läge im echten Projekt im Backend und wird hier nur importiert) ----------

export interface TenantConfig { name: string; color: string; modules: { shop: boolean } }

// Validator, der ALLE Fehler sammelt und dann einmal wirft. Backend-Start und Console nutzen ihn beide,
// so kann die Console nichts speichern, womit das Backend danach nicht mehr hochkommt.
export function parseTenantConfig(raw: unknown, slug: string): TenantConfig {
    const errors: string[] = [];
    const r = (raw ?? {}) as Record<string, any>;
    if (typeof r.name !== 'string' || !r.name.trim()) errors.push('name: fehlt');
    if (typeof r.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(r.color)) errors.push('color: #rrggbb erwartet');
    if (typeof r.modules?.shop !== 'boolean') errors.push('modules.shop: true/false erwartet');
    if (errors.length) throw new Error(`tenants/${slug}/tenant.json: ${errors.join('; ')}`);
    return { name: r.name, color: r.color, modules: { shop: r.modules.shop } };
}

// Statistik als reine Funktion: bekommt nur "führe SQL aus, gib Zeilen zurück".
export type RowsFn = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const STAT_QUERIES = {
    totalUsers:    `SELECT COUNT(*) AS value FROM users WHERE deleted_at IS NULL`,
    newUsersToday: `SELECT COUNT(*) AS value FROM users WHERE created_at >= date_trunc('day', now())`,
    // Mehrere Zählungen in einem Durchlauf ginge mit COUNT(*) FILTER (WHERE …); Zeitreihen ohne Lücken
    // mit generate_series(von, bis, '1 day') LEFT JOIN auf date_trunc('day', created_at).
    openOrders:    `SELECT COUNT(*) AS value FROM orders WHERE status = 'open'`,
} as const;

export async function collectStats(rows: RowsFn): Promise<Record<keyof typeof STAT_QUERIES, number>> {
    const keys = Object.keys(STAT_QUERIES) as (keyof typeof STAT_QUERIES)[];
    const results = await Promise.all(keys.map((k) => rows(STAT_QUERIES[k])));
    // COUNT(*) ist bigint und kommt von pg als String zurück -> ausdrücklich in Zahl wandeln.
    return Object.fromEntries(keys.map((k, i) => [k, Number(results[i][0].value)])) as Record<keyof typeof STAT_QUERIES, number>;
}

// ---------- Console ----------

export interface ConsoleDeps {
    tenantsDir: string;
    /** Öffnet die DB eines Mandanten, ruft fn mit dem rows-Callback auf, schließt wieder. */
    withTenantDb: <T>(slug: string, fn: (rows: RowsFn) => Promise<T>) => Promise<T>;
    /** Namen laufender Container, oder null wenn Docker nicht erreichbar ist (Status dann "unbekannt"). */
    runningContainers: () => Promise<Set<string> | null>;
    restart: (container: string) => Promise<void>;
}

const containerName = (slug: string) => `app-${slug}-backend`;

export function createConsole(deps: ConsoleDeps): http.Server {
    const configFile = (slug: string) => path.join(deps.tenantsDir, slug, 'tenant.json');

    // Der Slug kommt aus der URL. Er wird nie zu einem Pfad zusammengebaut, bevor er nicht in dieser
    // Liste gefunden wurde -> "../../etc" kann keine Datei außerhalb treffen.
    const tenantSlugs = () => fs.readdirSync(deps.tenantsDir)
        .filter((slug) => !slug.startsWith('_') && fs.existsSync(configFile(slug)))
        .sort();

    const validate = (slug: string, raw: unknown): string | null => {
        try { parseTenantConfig(raw, slug); return null; } catch (err) { return (err as Error).message; }
    };

    async function listTenants() {
        const running = await deps.runningContainers();
        return tenantSlugs().map((slug) => {
            // Rohdaten zeigen, auch wenn sie ungültig sind: die Übersicht soll kaputte Mandanten anzeigen,
            // nicht an ihnen scheitern.
            let raw: unknown = null, error: string | null;
            try { raw = JSON.parse(fs.readFileSync(configFile(slug), 'utf8')); error = validate(slug, raw); }
            catch (err) { error = `kein gültiges JSON: ${(err as Error).message}`; }
            return { slug, config: raw, error, running: running ? running.has(containerName(slug)) : null };
        });
    }

    // Atomar schreiben: erst daneben, dann umbenennen. rename() im selben Verzeichnis ist atomar,
    // ein Backend, das gerade liest, sieht nie eine halbe Datei.
    function saveConfig(slug: string, raw: unknown) {
        const tmp = `${configFile(slug)}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n');
        fs.renameSync(tmp, configFile(slug));
    }

    return http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const json = (status: number, body: unknown) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(body));
        };
        const handle = async () => {
            if (!isLocalRequest(req)) return json(403, { error: 'nur lokal' });

            if (req.method === 'GET' && url.pathname === '/') {
                // Datei ZUERST lesen: wirft readFileSync nach writeHead, sind die Header schon gesendet.
                const html = fs.readFileSync(path.join(import.meta.dirname, 'mandanten-console-lokal.html'));
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                return res.end(html);
            }
            if (req.method === 'GET' && url.pathname === '/api/tenants') return json(200, await listTenants());

            // /api/tenants/<slug>/<aktion>
            const m = url.pathname.match(/^\/api\/tenants\/([^/]+)\/(stats|save|restart)$/);
            if (!m || !tenantSlugs().includes(m[1])) return json(404, { error: 'not found' });
            const [, slug, action] = m;

            if (req.method === 'GET' && action === 'stats') {
                // DB-Fehler sind hier ein normales Ergebnis (Mandant läuft gerade nicht), kein 500.
                try { return json(200, { stats: await deps.withTenantDb(slug, collectStats) }); }
                catch (err) { return json(200, { stats: null, error: (err as Error).message }); }
            }
            if (req.method === 'POST' && action === 'save') {
                const raw = await readJsonBody(req);
                const error = validate(slug, raw);
                if (error) return json(400, { error });
                saveConfig(slug, raw);
                return json(200, { ok: true });
            }
            if (req.method === 'POST' && action === 'restart') {
                // Nötig, wenn das Backend seine Konfig nur beim Start liest.
                await deps.restart(containerName(slug));
                return json(200, { ok: true });
            }
            return json(404, { error: 'not found' });
        };
        handle().catch((err: Error) => {
            // Waren die Header schon raus, nur die Antwort beenden (ein zweites writeHead würde den Prozess beenden).
            if (res.headersSent) return void res.end();
            json(500, { error: err.message });
        });
    });
}

// Schutz für einen Server ohne Login auf localhost:
// - Host-Header prüfen: wehrt DNS-Rebinding ab (fremde Domain, die auf 127.0.0.1 zeigt).
// - Bei schreibenden Anfragen den Origin prüfen: wehrt Formulare/fetch von fremden Seiten ab (CSRF).
//   Browser schicken bei POST immer einen Origin-Header; curl schickt keinen und darf durch.
function isLocalRequest(req: http.IncomingMessage): boolean {
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
    if (!local.test(req.headers.host ?? '')) return false;
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && !local.test(origin.replace(/^https?:\/\//, ''))) return false;
    return true;
}

function readJsonBody(req: http.IncomingMessage, limit = 1024 * 1024): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limit) { reject(new Error('Body zu groß')); req.destroy(); } else chunks.push(chunk);
        });
        // Erst am Ende dekodieren: ein Umlaut kann über zwei Chunks verteilt sein.
        req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
        req.on('error', reject);
    });
}

// ---------- Echte Abhängigkeiten: pg + docker ----------

function realDeps(tenantsDir: string, urlTemplate: string): ConsoleDeps {
    return {
        tenantsDir,
        async withTenantDb(slug, fn) {
            const { default: pg } = await import('pg' as string); // erst hier, damit die Demo ohne pg läuft
            // Eine kurze Verbindung pro Abfrage-Runde statt Pool: die Console fragt selten, und ein
            // gestoppter Mandant soll nach 3 s als Fehler erscheinen statt die Seite hängen zu lassen.
            const client = new pg.Client({ connectionString: urlTemplate.replace('{slug}', slug), connectionTimeoutMillis: 3000 });
            try {
                await client.connect();
                return await fn(async (sql, params) => (await client.query(sql, params)).rows);
            } finally {
                await client.end().catch(() => undefined);
            }
        },
        async runningContainers() {
            // execFile statt exec: Argumente als Array, keine Shell, kein Quoting-Problem.
            try { return new Set((await run('docker', ['ps', '--format', '{{.Names}}'])).stdout.split('\n').filter(Boolean)); }
            catch { return null; }
        },
        async restart(container) { await run('docker', ['restart', container]); },
    };
}

// ---------- Demo ----------

async function demo(keep: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-demo-'));
    const write = (slug: string, cfg: unknown) => {
        fs.mkdirSync(path.join(dir, slug), { recursive: true });
        fs.writeFileSync(path.join(dir, slug, 'tenant.json'), JSON.stringify(cfg));
    };
    write('alpha', { name: 'Alpha', color: '#336699', modules: { shop: true } });
    write('beta', { name: '', color: 'rot', modules: {} }); // absichtlich kaputt
    fs.mkdirSync(path.join(dir, '_template'));               // kein Mandant

    const restarted: string[] = [];
    const server = createConsole({
        tenantsDir: dir,
        withTenantDb: async (slug, fn) => {
            if (slug === 'beta') throw new Error('connect ECONNREFUSED');
            return fn(async (sql) => [{ value: sql.includes('orders') ? '3' : '42' }]); // wie pg: Zahlen als String
        },
        runningContainers: async () => new Set(['app-alpha-backend']),
        restart: async (c) => { restarted.push(c); },
    });
    // Ausdrücklich 127.0.0.1: ohne Host-Angabe lauscht Node auf ALLEN Schnittstellen (auch im WLAN).
    await new Promise<void>((r) => server.listen(keep ? 3099 : 0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = (p: string, body: unknown, headers = {}) =>
        fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    const tenants = await (await fetch(`${base}/api/tenants`)).json() as any[];
    assert.deepEqual(tenants.map((t) => [t.slug, t.running, t.error === null]), [['alpha', true, true], ['beta', false, false]]);
    assert.match(tenants[1].error, /name: fehlt; color: #rrggbb erwartet; modules\.shop/); // alle Fehler auf einmal

    assert.deepEqual(await (await fetch(`${base}/api/tenants/alpha/stats`)).json(), { stats: { totalUsers: 42, newUsersToday: 42, openOrders: 3 } });
    assert.equal((await (await fetch(`${base}/api/tenants/beta/stats`)).json() as any).stats, null);

    assert.equal((await post('/api/tenants/alpha/save', { name: 'Alpha', color: 'blau', modules: { shop: true } })).status, 400);
    assert.equal((await post('/api/tenants/alpha/save', { name: 'Alpha 2', color: '#112233', modules: { shop: false } })).status, 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'alpha', 'tenant.json'), 'utf8')).name, 'Alpha 2');
    assert.ok(!fs.existsSync(path.join(dir, 'alpha', 'tenant.json.tmp')));

    assert.equal((await post('/api/tenants/..%2F..%2Fetc/save', {})).status, 404);           // Slug nur aus der Ordnerliste
    assert.equal((await post('/api/tenants/alpha/restart', {}, { Origin: 'https://example.com' })).status, 403); // fremde Seite
    assert.equal((await post('/api/tenants/alpha/restart', {})).status, 200);
    assert.deepEqual(restarted, ['app-alpha-backend']);
    assert.equal((await fetch(`${base}/`)).status, 200);

    console.log('Demo ok');
    if (keep) { console.log(`Console läuft: ${base}  (Strg+C beendet)`); return; }
    server.close();
    fs.rmSync(dir, { recursive: true });
}

if (process.argv.includes('--demo')) {
    await demo(process.argv.includes('--keep'));
} else {
    const deps = realDeps(path.resolve(process.env.TENANTS_DIR ?? 'tenants'), process.env.DATABASE_URL_TEMPLATE ?? 'postgres://localhost/app_{slug}');
    createConsole(deps).listen(3099, '127.0.0.1', () => console.log('Mandanten-Console: http://127.0.0.1:3099'));
}
