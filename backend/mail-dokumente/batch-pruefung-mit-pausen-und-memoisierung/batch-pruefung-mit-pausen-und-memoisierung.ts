/*
 * Batch über viele Datensätze: Pausen, eine Suche pro Firma, eine DNS-Abfrage pro Domain
 *
 * Wozu:      Ein Lauf ergänzt hunderte Datensätze um etwas, das von außen kommt (hier: Mailadresse einer
 *            Firma suchen und deren Domain prüfen). Viele Datensätze teilen sich dieselbe Firma bzw. Domain.
 *            Ohne Gedächtnis fragt man dieselbe Quelle dutzendfach und wird gesperrt (HTTP 429).
 * Ablauf:    1. Vorwissen aus dem Speicher laden: pro Firma Adresse oder `null` (= schon erfolglos gesucht).
 *            2. Je Datensatz: eigenes Feld -> Vorwissen -> erst dann externe Suche.
 *            3. Vor jeder externen Suche außer der ersten eine feste Pause.
 *            4. Die teure Ressource für die Suche (Browser) entsteht erst bei der ersten echten Suche
 *               und wird im `finally` geschlossen.
 *            5. Pro Domain genau eine Prüfung: Map<domain, Promise<Urteil>>.
 *            6. Ergebnis sofort je Datensatz speichern; Abbruch (AbortSignal) lässt Fertiges stehen.
 * Herkunft:  eigenes Projekt (privat): lib/mail-check.ts (firmenWissen, pruefeMailadressen)
 * Braucht:   nichts. Geprüft mit Node 22.
 * Starten:   node batch-pruefung-mit-pausen-und-memoisierung.ts
 * Geprüft:   ja, am 2026-11-15 mit `node batch-pruefung-mit-pausen-und-memoisierung.ts` und `tsc --noEmit --strict`
 *
 * Die Domain-Prüfung selbst steht im Eintrag dns-mx-pruefung; hier ist sie nur eine injizierte Funktion.
 */
import assert from 'node:assert/strict';

// Vier Ergebniswerte PLUS "Feld fehlt". Das fehlende Feld ist ein eigener Zustand: nie geprüft
// (Altbestand) oder die Suche selbst ist gescheitert. Nur so kann ein späterer Lauf genau diese nachholen.
export type Check = 'ok' | 'dead' | 'unknown' | 'none'; // none = gesucht, nichts gefunden

export interface Item {
    id: string;
    company: string;
    email?: string;
    check?: Check;
}

export interface Store {
    list(): Promise<Item[]>;
    get(id: string): Promise<Item | null>;
    update(id: string, patch: Partial<Item>): Promise<void>;
}

export interface Finder {
    /** Adresse oder null = wirklich nichts gefunden. Wirft, wenn die Suche selbst scheitert. */
    find(item: Item): Promise<string | null>;
    close(): Promise<void>;
}

export interface BatchOptions {
    store: Store;
    /** Fabrik statt fertiger Instanz: steht alles schon im Vorwissen, startet kein Browser. */
    createFinder: () => Promise<Finder>;
    checkDomain: (email: string) => Promise<Exclude<Check, 'none'>>;
    pauseMs?: number;
    signal?: AbortSignal;
    onProgress?: (current: number, total: number) => void;
}

/** Was über die Firmen schon bekannt ist, auch aus früheren Läufen. Eine Adresse schlägt ein "none". */
export async function companyKnowledge(store: Store): Promise<Map<string, string | null>> {
    const known = new Map<string, string | null>();
    for (const item of await store.list()) {
        if (item.email && item.check !== 'dead') known.set(item.company, item.email);
        else if (item.check === 'none' && !known.has(item.company)) known.set(item.company, null);
    }
    return known;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runBatch(ids: string[], o: BatchOptions) {
    const out = { checked: 0, ok: 0, dead: 0, unknown: 0, none: 0, searchFailed: 0 };
    const pauseMs = o.pauseMs ?? 1500;
    // Map mit `null` als gültigem Wert: darum unten `has()` statt `get() ?? ...`.
    const perCompany = await companyKnowledge(o.store);
    // Das PROMISE wird gemerkt, nicht das Ergebnis: auch zwei Prüfungen, die sich überlappen,
    // teilen sich dann eine Abfrage.
    const perDomain = new Map<string, Promise<Exclude<Check, 'none'>>>();
    let finder: Finder | null = null;
    let searchedBefore = false;

    try {
        for (let i = 0; i < ids.length; i++) {
            if (o.signal?.aborted) break; // vor jedem Datensatz; bisher Gespeichertes bleibt
            const item = await o.store.get(ids[i]);
            if (!item) continue;
            o.onProgress?.(i + 1, ids.length);

            let email: string | null = item.email ?? null;
            if (!email) {
                if (perCompany.has(item.company)) {
                    email = perCompany.get(item.company)!;
                } else {
                    // Pause nur ZWISCHEN zwei Suchen, nicht vor der ersten und nicht bei Treffern aus dem Gedächtnis.
                    if (searchedBefore && pauseMs > 0) await sleep(pauseMs);
                    searchedBefore = true;
                    finder ??= await o.createFinder();
                    try {
                        email = await finder.find(item);
                    } catch {
                        // Suche gescheitert (Timeout, Seite umgebaut): NICHT "none" speichern und nichts merken.
                        // Sonst gälte die Firma als "erfolglos gesucht" und käme nie wieder dran.
                        out.searchFailed++;
                        continue;
                    }
                    perCompany.set(item.company, email);
                }
            }

            out.checked++;
            if (!email) {
                await o.store.update(item.id, { check: 'none' });
                out.none++;
                continue;
            }
            const domain = email.split('@')[1] ?? '';
            if (!perDomain.has(domain)) perDomain.set(domain, o.checkDomain(email));
            const verdict = await perDomain.get(domain)!;
            await o.store.update(item.id, { email, check: verdict });
            out[verdict]++;
        }
    } finally {
        await finder?.close(); // auch bei Fehler oder Abbruch; `?.`, weil evtl. nie erzeugt
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
function memoryStore(items: Item[]): Store {
    const map = new Map(items.map((i) => [i.id, { ...i }]));
    return {
        list: async () => [...map.values()],
        get: async (id) => map.get(id) ?? null,
        update: async (id, patch) => { Object.assign(map.get(id)!, patch); },
    };
}

async function demo() {
    const store = memoryStore([
        { id: '1', company: 'Acme' },                                        // wird gesucht
        { id: '2', company: 'Acme' },                                        // Treffer aus dem Lauf
        { id: '3', company: 'Globex', email: 'jobs@globex.example' },         // hat schon eine Adresse
        { id: '4', company: 'Initech' },                                     // Suche findet nichts
        { id: '5', company: 'Initech' },                                     // "nichts" gilt auch hier, keine zweite Suche
        { id: '6', company: 'Hooli' },                                       // Suche wirft
        { id: '7', company: 'Umbrella' },                                    // Vorwissen aus früherem Lauf
        { id: 'old', company: 'Umbrella', email: 'hr@globex.example', check: 'ok' },
    ]);
    const searches: string[] = [];
    const domainChecks: string[] = [];
    let finderCreated = 0;
    let finderClosed = 0;
    const createFinder = async (): Promise<Finder> => {
        finderCreated++;
        return {
            find: async (item) => {
                searches.push(item.company);
                if (item.company === 'Hooli') throw new Error('timeout');
                return item.company === 'Acme' ? 'jobs@acme.example' : null;
            },
            close: async () => { finderClosed++; },
        };
    };
    const checkDomain = async (email: string) => {
        domainChecks.push(email.split('@')[1]);
        return 'ok' as const;
    };

    const t0 = Date.now();
    const out = await runBatch(['1', '2', '3', '4', '5', '6', '7'], { store, createFinder, checkDomain, pauseMs: 40 });

    assert.deepEqual(searches, ['Acme', 'Initech', 'Hooli']);               // eine Suche pro Firma
    assert.deepEqual(domainChecks, ['acme.example', 'globex.example']);     // eine Prüfung pro Domain (3 und 7 teilen sie)
    assert.ok(Date.now() - t0 >= 80, 'zwei Pausen zwischen drei Suchen');
    assert.deepEqual(out, { checked: 6, ok: 4, dead: 0, unknown: 0, none: 2, searchFailed: 1 });
    assert.equal((await store.get('2'))?.email, 'jobs@acme.example');
    assert.equal((await store.get('5'))?.check, 'none');
    assert.equal((await store.get('6'))?.check, undefined);                 // gescheitert = Feld fehlt = nächster Lauf sucht wieder
    assert.deepEqual([finderCreated, finderClosed], [1, 1]);

    // Zweiter Lauf über dieselben Datensätze: alles aus dem Speicher, kein Finder nötig (außer für Hooli)
    searches.length = 0;
    await runBatch(['1', '2', '4', '5'], { store, createFinder, checkDomain, pauseMs: 0 });
    assert.deepEqual(searches, []);
    assert.equal(finderCreated, 1);

    // Abbruch: nichts wird mehr angefasst, close läuft trotzdem sauber
    const aborted = await runBatch(['6'], { store, createFinder, checkDomain, signal: AbortSignal.abort() });
    assert.equal(aborted.checked, 0);
    console.log('ok: 3 Suchen für 7 Datensätze, 2 DNS-Prüfungen, gescheiterte Suche bleibt offen');
}

demo().catch((err) => { console.error(err); process.exit(1); });
