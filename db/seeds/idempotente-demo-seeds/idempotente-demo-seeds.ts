/*
 * Demo-Daten per YAML, idempotente Seeds und "Alter" der Daten nachstellen
 * Wozu:      Eine Demo-Installation soll nach jedem Start gleich aussehen: dieselben User, dieselben Chats,
 *            und sie soll wirken, als liefe sie schon seit N Tagen. Die Seeds laufen bei JEDEM Containerstart,
 *            müssen also beliebig oft laufen dürfen, ohne etwas zu verdoppeln oder zu verändern.
 * Ablauf:    1. users:     aus der YAML anlegen, vorhandene Nicknames überspringen.
 *            2. relations: Nicknames in IDs auflösen, Chats pro Paar nur einmal anlegen, Zeiten relativ zu jetzt.
 *            3. extra:     SEED_USERS künstliche User, Werte deterministisch aus dem Nickname (0 = nichts tun).
 *            4. backdate:  als Letztes Zeitstempel stauchen, sodass alles in [jetzt - SEED_AGE_DAYS, jetzt] liegt.
 *            Reihenfolge zählt: erst User, dann was auf sie verweist, das Stauchen ganz am Ende.
 * Herkunft:  YourBrand: backend/src/database/seeds/demo-seed.ts, demo-relations-seed.ts, seed-extra-users.ts,
 *            seed-shared.ts (RNG), seed-backdate.ts, backend/docker-entrypoint.sh
 * Braucht:   PostgreSQL (geprüft mit 16), Node 22, npm-Pakete pg 8 und js-yaml 5 (+ @types/pg, @types/js-yaml,
 *            @types/node für tsc). Datendatei idempotente-demo-seeds.yml im selben Ordner.
 * Starten:   npm i pg js-yaml && createdb ref_demo && PGDATABASE=ref_demo node idempotente-demo-seeds.ts demo
 *            (ohne Argument nur Aufrufhilfe; demo löscht Tabellen und läuft nur in einer Datenbank, die auf _demo endet.
 *            Die Datenbank heißt daher z. B. ref_demo, nicht ref.)
 *            Einzelschritt (so ruft ihn das .sh daneben auf): node idempotente-demo-seeds.ts users|relations|extra|backdate
 * Geprüft:   ja, am 2026-11-15 mit node idempotente-demo-seeds.ts (PostgreSQL 16, pg 8.23, js-yaml 5.5) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { load } from 'js-yaml';   // benannter Import: js-yaml 5 (ESM) hat keinen Default-Export
import { Pool } from 'pg';

type SeedFile = {
    users: { nickname: string; role: 'user' | 'admin'; bio: string }[];
    conversations: {
        between: [string, string];
        started_minutes_ago: number;
        messages: { from: string; minutes_ago: number; text: string }[];
    }[];
};

const pool = new Pool();   // Verbindung über PG*-Umgebungsvariablen
// Neben dem Skript suchen, nicht im aktuellen Verzeichnis: der Entrypoint startet von woanders.
const loadSeedFile = () =>
    load(readFileSync(path.join(path.dirname(process.argv[1]!), 'idempotente-demo-seeds.yml'), 'utf8')) as SeedFile;

// ---------------------------------------------------------------- 1. User aus der YAML
async function seedUsers(seed: SeedFile): Promise<number> {
    let created = 0;
    for (const u of seed.users) {
        // Der fachliche Schlüssel (nickname) entscheidet, nicht die ID. DO NOTHING statt DO UPDATE:
        // Was jemand in der laufenden Demo am Profil geändert hat, überschreibt der Neustart nicht.
        const { rowCount } = await pool.query(
            `INSERT INTO users (nickname, role, bio) VALUES ($1, $2, $3) ON CONFLICT (nickname) DO NOTHING`,
            [u.nickname, u.role, u.bio ?? '']);
        created += rowCount ?? 0;
    }
    return created;
}

// ---------------------------------------------------------------- 2. Beziehungen
async function seedRelations(seed: SeedFile, now: Date): Promise<number> {
    const { rows } = await pool.query<{ id: string; nickname: string }>('SELECT id, nickname FROM users');
    const ids = new Map(rows.map((r) => [r.nickname, r.id]));
    // Tippfehler in der YAML sofort und verständlich melden, statt später an einem NOT NULL zu scheitern.
    const idOf = (nickname: string) => ids.get(nickname) ?? assert.fail(`unknown nickname in seed file: ${nickname}`);
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

    let created = 0;
    for (const c of seed.conversations) {
        // Paar sortieren: "bob, cleo" und "cleo, bob" sind dieselbe Unterhaltung (Unique-Constraint auf dem Paar).
        const [a, b] = c.between.map(idOf).sort((x, y) => Number(x) - Number(y));
        // Unterhaltung und Nachrichten in EINER Transaktion: bricht der Lauf dazwischen ab, gibt es
        // weder die Unterhaltung noch halbe Nachrichten, und der nächste Lauf legt beides vollständig an.
        const tx = await pool.connect();
        try {
            await tx.query('BEGIN');
            const { rows: [conv] } = await tx.query(
                `INSERT INTO conversations (user_a, user_b, created_at) VALUES ($1, $2, $3)
                 ON CONFLICT (user_a, user_b) DO NOTHING RETURNING id`, [a, b, ago(c.started_minutes_ago)]);
            // Keine Zeile zurück = gab es schon. Dann auch die Nachrichten nicht anfassen: sie haben keinen
            // eigenen fachlichen Schlüssel, ein zweiter Lauf würde sie sonst verdoppeln.
            if (!conv) { await tx.query('ROLLBACK'); continue; }
            for (const m of c.messages) {
                await tx.query('INSERT INTO messages (conversation_id, sender_id, body, sent_at) VALUES ($1, $2, $3, $4)',
                    [conv.id, idOf(m.from), m.text, ago(m.minutes_ago)]);
            }
            await tx.query('COMMIT');
        } catch (err) {
            await tx.query('ROLLBACK').catch(() => undefined);
            throw err;
        } finally {
            tx.release();
        }
        created++;
    }
    return created;
}

// ---------------------------------------------------------------- 3. Menge per Env, Zufall deterministisch
/** FNV-1a: macht aus einem stabilen Schlüssel einen Startwert. */
function seedFromString(key: string): number {
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

/** Kleiner Zufallsgenerator mit Startwert (mulberry32). Math.random() lässt sich nicht starten. */
function createRng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

async function seedExtraUsers(count: number): Promise<number> {
    if (count <= 0) return 0;   // Standard 0: in normalen Umgebungen tut dieser Schritt nichts
    let created = 0;
    for (let i = 1; i <= count; i++) {
        const nickname = `seed_user_${String(i).padStart(4, '0')}`;
        // Ein Generator PRO User, gestartet aus seinem Namen, nicht ein gemeinsamer für die ganze Schleife:
        // Erhöht man später SEED_USERS von 50 auf 80, behalten die ersten 50 exakt ihre Werte. Mit einem
        // gemeinsamen Generator hinge jeder Wert davon ab, wie viele vor ihm gezogen wurden.
        const rng = createRng(seedFromString(`extra:${nickname}`));
        const karma = Math.floor(rng() * 500);
        const { rowCount } = await pool.query(
            `INSERT INTO users (nickname, role, bio, karma) VALUES ($1, 'user', '', $2) ON CONFLICT (nickname) DO NOTHING`,
            [nickname, karma]);
        created += rowCount ?? 0;
    }
    return created;
}

// ---------------------------------------------------------------- 4. Alter nachstellen
// Stabiler Wert 0..1 aus einer ID, direkt in SQL. random() ergäbe bei jedem Lauf andere Anmeldedaten.
const hash01 = (col: string, salt: string) =>
    `(('x' || substr(md5(${col}::text || '${salt}'), 1, 8))::bit(32)::bigint / 4294967296.0)`;

/**
 * Lässt die Daten aussehen, als liefe die Installation seit `ageDays` Tagen. `now` kommt als Parameter
 * herein, damit alle Statements denselben Bezugspunkt haben (und der Test ihn festhalten kann).
 */
async function backdate(ageDays: number, now: Date): Promise<void> {
    if (ageDays <= 0) return;
    const launch = new Date(now.getTime() - ageDays * 86_400_000);
    const tx = await pool.connect();
    try {
        await tx.query('BEGIN');
        // (a) Aktivität: EIN Faktor für alle Tabellen, gemessen am ältesten Zeitstempel überhaupt.
        //     Würde man jede Tabelle für sich stauchen, läge eine Nachricht plötzlich vor ihrer Unterhaltung.
        //     Die Sekunde Toleranz verhindert, dass Rundungsreste einen zweiten Lauf noch einmal stauchen lassen.
        const { rows: [{ factor }] } = await tx.query<{ factor: number }>(
            `SELECT CASE WHEN o.t < $2::timestamptz - interval '1 second'
                         THEN EXTRACT(EPOCH FROM $1::timestamptz - $2::timestamptz) / EXTRACT(EPOCH FROM $1::timestamptz - o.t)
                         ELSE 1 END::float8 AS factor
             FROM (SELECT LEAST((SELECT min(created_at) FROM conversations), (SELECT min(sent_at) FROM messages)) AS t) o`,
            [now, launch]);
        if (factor < 1) {
            // Abstand zu "jetzt" mal Faktor: "vor 5 Minuten" bleibt fast "vor 5 Minuten", das Älteste landet am Starttag.
            // Tabellen- und Spaltennamen stehen fest im Code, nur Werte gehen als Parameter hinein.
            for (const [table, col] of [['conversations', 'created_at'], ['messages', 'sent_at']]) {
                await tx.query(`UPDATE ${table} SET ${col} = $1::timestamptz - ($1::timestamptz - ${col}) * $2::float8
                                WHERE ${col} < $1::timestamptz`, [now, factor]);
            }
        }
        // (b) Anmeldedatum: aus der ID verteilt zwischen Start und jetzt. sqrt schiebt die Werte nach hinten
        //     (wachsende Plattform), Admins gibt es von Anfang an. Nie später als die erste eigene Aktivität.
        await tx.query(
            `UPDATE users u SET created_at = GREATEST($2::timestamptz, LEAST(
                 $2::timestamptz + ($1::timestamptz - $2::timestamptz) *
                     CASE WHEN u.role = 'admin' THEN 0.02 * ${hash01('u.id', 'created')} ELSE sqrt(${hash01('u.id', 'created')}) END,
                 (SELECT min(t) - interval '1 hour' FROM (
                      SELECT created_at AS t FROM conversations c WHERE u.id IN (c.user_a, c.user_b)
                      UNION ALL SELECT sent_at FROM messages m WHERE m.sender_id = u.id) first_activity)))`,
            [now, launch]);
        await tx.query('COMMIT');
    } catch (err) {
        await tx.query('ROLLBACK');
        throw err;
    } finally {
        tx.release();
    }
}

// ---------------------------------------------------------------- Schema (im echten Projekt: Migrationen)
const SCHEMA = `
    CREATE TABLE IF NOT EXISTS users (
        id bigserial PRIMARY KEY, nickname text NOT NULL UNIQUE, role text NOT NULL DEFAULT 'user',
        bio text NOT NULL DEFAULT '', karma int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS conversations (
        id bigserial PRIMARY KEY, user_a bigint NOT NULL REFERENCES users, user_b bigint NOT NULL REFERENCES users,
        created_at timestamptz NOT NULL DEFAULT now(), CHECK (user_a < user_b), UNIQUE (user_a, user_b));
    CREATE TABLE IF NOT EXISTS messages (
        id bigserial PRIMARY KEY, conversation_id bigint NOT NULL REFERENCES conversations,
        sender_id bigint NOT NULL REFERENCES users, body text NOT NULL, sent_at timestamptz NOT NULL DEFAULT now());`;

// ---------------------------------------------------------------- Demo
async function demo() {
    // Die Demo löscht users, conversations und messages. Nur in einer Datenbank, deren Name auf _demo endet.
    const { rows: [{ db }] } = await pool.query('SELECT current_database() AS db');
    if (!String(db).endsWith('_demo')) {
        throw new Error(`demo löscht Tabellen und läuft nur in einer Datenbank, die auf _demo endet (aktuell: ${db})`);
    }
    await pool.query('DROP TABLE IF EXISTS messages, conversations, users');
    await pool.query(SCHEMA);
    const seed = loadSeedFile();
    const now = new Date();
    const AGE_DAYS = 10;
    const runAll = async (extra: number, at: Date) => {
        const counts = [await seedUsers(seed), await seedRelations(seed, at), await seedExtraUsers(extra)];
        await backdate(AGE_DAYS, at);
        return counts;
    };
    const snapshot = async () => (await pool.query(`
        SELECT (SELECT json_agg(u ORDER BY id) FROM users u) AS users,
               (SELECT json_agg(c ORDER BY id) FROM conversations c) AS conversations,
               (SELECT json_agg(m ORDER BY id) FROM messages m) AS messages`)).rows[0];

    // 1. Erster Start legt alles an, der zweite ändert nichts (auch die gestauchten Zeiten nicht).
    assert.deepEqual(await runAll(3, now), [4, 2, 3]);
    const first = await snapshot();
    assert.deepEqual(await runAll(3, now), [0, 0, 0]);
    assert.deepEqual(await snapshot(), first);

    // 2. Mehr künstliche User: nur die neuen kommen dazu, die alten behalten ihre Werte.
    assert.deepEqual(await runAll(5, now), [0, 0, 2]);
    assert.deepEqual((await snapshot()).users.slice(0, 7), first.users);

    // 3. Alter: nichts liegt vor dem "Starttag", die Reihenfolge der Nachrichten ist erhalten,
    //    kein User hat sich nach seiner ersten Nachricht angemeldet.
    const launch = now.getTime() - AGE_DAYS * 86_400_000;
    const { rows: [t] } = await pool.query(`
        SELECT (SELECT min(sent_at) FROM messages) AS oldest,
               (SELECT min(created_at) FROM users) AS first_user,
               (SELECT array_agg(id ORDER BY sent_at) FROM messages) AS msg_order,
               (SELECT count(*)::int FROM messages m JOIN users u ON u.id = m.sender_id WHERE u.created_at > m.sent_at) AS too_late,
               (SELECT count(*)::int FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.sent_at < c.created_at) AS before_conv`);
    assert.ok(Math.abs(t.oldest.getTime() - (launch + (10 / 43200) * AGE_DAYS * 86_400_000)) < 2000);   // 43190 von 43200 Minuten
    assert.ok(t.first_user.getTime() >= launch - 1000);
    assert.deepEqual(t.msg_order.map(Number), [1, 2, 4, 3, 5]);   // nach Alter laut YAML: 43190, 20000, 1430, 45, 5 Minuten
    assert.deepEqual([t.too_late, t.before_conv], [0, 0]);

    // 4. Neustart am nächsten Tag: wieder genau AGE_DAYS alt, nichts wandert vor den neuen Starttag.
    const tomorrow = new Date(now.getTime() + 86_400_000);
    await runAll(5, tomorrow);
    const { rows: [t2] } = await pool.query('SELECT (SELECT min(created_at) FROM conversations) AS oldest, (SELECT count(*)::int FROM messages) AS n');
    assert.ok(Math.abs(t2.oldest.getTime() - (tomorrow.getTime() - AGE_DAYS * 86_400_000)) < 2000);
    assert.equal(t2.n, 5);

    console.log('idempotente-demo-seeds: alle Prüfungen bestanden');
}

async function main() {
    const step = process.argv[2];
    if (!step) {
        // Kein Standardschritt: ein verlorenes Argument darf nie die Demo (mit DROP TABLE) auslösen.
        console.error('Aufruf: node idempotente-demo-seeds.ts schema|users|relations|extra|backdate|demo');
        console.error('  demo löscht users, conversations, messages und läuft nur in einer Datenbank, die auf _demo endet.');
        process.exitCode = 2;
        return;
    }
    const now = new Date();
    // Mengen und Alter per Umgebung; fehlt die Variable, gilt 0 = Schritt tut nichts.
    const env = (name: string) => Number.parseInt(process.env[name] ?? '0', 10) || 0;
    if (step === 'demo') await demo();
    else if (step === 'schema') await pool.query(SCHEMA);
    else if (step === 'users') console.log(`users: ${await seedUsers(loadSeedFile())} created`);
    else if (step === 'relations') console.log(`relations: ${await seedRelations(loadSeedFile(), now)} created`);
    else if (step === 'extra') console.log(`extra: ${await seedExtraUsers(env('SEED_USERS'))} created`);
    else if (step === 'backdate') await backdate(env('SEED_AGE_DAYS'), now);
    else throw new Error(`unknown step: ${step}`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());
