/*
 * Automatische Sperre nach Meldungen, die sich nicht mit Zweitkonten auslösen lässt
 * Wozu:      "Ab 10 Meldungen wird das Konto gesperrt" ist eine Einladung: ein Nutzer mit 10 frischen Wegwerf-
 *            Konten (oder einer, der zehnmal meldet) sperrt jeden, auch den Betreiber. Die Regel braucht drei
 *            Bremsen, damit sie Spam stoppt, aber nicht zur Waffe wird.
 * Ablauf:    1. Zählen: COUNT(DISTINCT reporter_id) über OFFENE Meldungen. Nur Melder mit bestätigter Adresse
 *               und einem Konto, das mindestens N Tage alt ist (Standard 7), nicht gelöscht.
 *            2. Schwelle und Mindestalter aus den Systemeinstellungen, damit die Moderation sie ohne Deploy dreht.
 *            3. Owner und Admins nie automatisch sperren; die Meldungen bleiben offen für einen Menschen.
 *            4. Nur auf Zeit sperren (72 h). Die endgültige Entscheidung trifft die Moderation.
 *            5. Als Queue-Job idempotent: bei einem Retry dieselbe Sperre wiederverwenden (Frist nicht verlängern),
 *               Benachrichtigung und Mail sind best-effort (siehe backend/queues-jobs/idempotenter-queue-job).
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/core/moderation/auto-suspend.processor.ts
 * Braucht:   Node 22 für die Demo (Entscheidung als reine Funktion, Daten im Speicher). Im Projekt: PostgreSQL,
 *            BullMQ-Worker. Das SQL steht in COUNT_SQL.
 * Starten:   node auto-sperre-nach-meldungen.ts
 * Geprüft:   teilweise: am 2026-12-02 die Zählregel und Entscheidung mit `node auto-sperre-nach-meldungen.ts`
 *            (Node 22.23) und tsc --noEmit --strict. COUNT_SQL nur gelesen.
 *
 * Grenzen:
 * - Geduldige Angreifer legen Konten an und warten 7 Tage. Die Schwelle hilft dann nur über die Zahl der
 *   Konten; eine Bestätigung per Telefon o. Ä. wäre die nächste Stufe. Darum nur auf Zeit.
 * - Meldungen, die die Moderation als unbegründet schließt, zählen nicht mehr (status = 'open').
 */
import assert from 'node:assert/strict';

export const COUNT_SQL = `
    SELECT count(DISTINCT r.reporter_id) AS count
      FROM reports r
      JOIN users ru ON ru.id = r.reporter_id
     WHERE r.reported_user_id = $1
       AND r.status = 'open'
       AND r.deleted_at IS NULL
       AND ru.deleted_at IS NULL
       AND ru.is_verified = true
       AND ru.created_at <= now() - make_interval(days => $2::int)`;

type Role = 'user' | 'admin' | 'owner';
type User = { id: string; role: Role; verified: boolean; createdAt: Date; deleted: boolean; bannedUntil: Date | null };
type Report = { reporterId: string; reportedId: string; status: 'open' | 'closed' };
export type Settings = { threshold: number; minReporterAgeDays: number; suspendHours: number };

/** Dieselbe Regel wie COUNT_SQL, für Tests und für die Demo. */
export function countQualifiedReporters(reportedId: string, reports: Report[], users: Map<string, User>, minAgeDays: number, now = new Date()): number {
    const cutoff = now.getTime() - minAgeDays * 86_400_000;
    const reporters = new Set<string>();
    for (const r of reports) {
        if (r.reportedId !== reportedId || r.status !== 'open') continue;
        const u = users.get(r.reporterId);
        if (!u || u.deleted || !u.verified || u.createdAt.getTime() > cutoff) continue;
        reporters.add(r.reporterId);   // DISTINCT: zehnmal melden zählt einmal
    }
    return reporters.size;
}

export type Decision = { action: 'none' } | { action: 'skip-privileged' } | { action: 'suspend'; until: Date };

export function decide(target: User, qualified: number, s: Settings, existingUntil: Date | null, now = new Date()): Decision {
    if (qualified < s.threshold) return { action: 'none' };
    if (target.role === 'owner' || target.role === 'admin') return { action: 'skip-privileged' };   // bleibt für Menschen
    // Retry: vorhandene Frist übernehmen, nicht bei jedem Lauf verlängern.
    return { action: 'suspend', until: existingUntil ?? new Date(now.getTime() + s.suspendHours * 3_600_000) };
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const now = new Date('2026-12-02T12:00:00Z');
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    const users = new Map<string, User>();
    const add = (id: string, over: Partial<User> = {}) =>
        users.set(id, { id, role: 'user', verified: true, createdAt: daysAgo(100), deleted: false, bannedUntil: null, ...over });
    const s: Settings = { threshold: 5, minReporterAgeDays: 7, suspendHours: 72 };

    add('target'); add('owner', { role: 'owner' });
    for (let i = 0; i < 3; i++) add(`old${i}`);                        // echte, alte Konten
    for (let i = 0; i < 10; i++) add(`fresh${i}`, { createdAt: daysAgo(1) });   // Wegwerf-Konten
    add('unverified', { verified: false });
    add('gone', { deleted: true });

    const reports: Report[] = [];
    const report = (from: string, to: string, status: Report['status'] = 'open') => reports.push({ reporterId: from, reportedId: to, status });
    // Angriff: 10 frische Konten, ein altes Konto meldet zehnmal, unbestätigt und gelöscht melden auch.
    for (let i = 0; i < 10; i++) { report(`fresh${i}`, 'target'); report('old0', 'target'); }
    report('unverified', 'target'); report('gone', 'target');
    let n = countQualifiedReporters('target', reports, users, s.minReporterAgeDays, now);
    assert.equal(n, 1, 'nur old0 zählt, und nur einmal');
    assert.deepEqual(decide(users.get('target')!, n, s, null, now), { action: 'none' });

    // Fünf unabhängige, alte, bestätigte Konten: Sperre auf Zeit.
    for (let i = 0; i < 4; i++) add(`peer${i}`);
    for (let i = 0; i < 4; i++) report(`peer${i}`, 'target');
    n = countQualifiedReporters('target', reports, users, s.minReporterAgeDays, now);
    assert.equal(n, 5);
    const d = decide(users.get('target')!, n, s, null, now);
    assert.equal(d.action, 'suspend');
    assert.equal((d as { until: Date }).until.toISOString(), '2026-12-05T12:00:00.000Z');
    // Retry eine Stunde später: Frist bleibt.
    assert.deepEqual(decide(users.get('target')!, n, s, (d as { until: Date }).until, new Date(now.getTime() + 3_600_000)), d);

    // Geschlossene Meldungen zählen nicht mehr.
    for (const r of reports) if (r.reporterId.startsWith('peer')) r.status = 'closed';
    assert.equal(countQualifiedReporters('target', reports, users, s.minReporterAgeDays, now), 1);

    // Owner wird nie automatisch gesperrt, auch nicht bei vielen echten Meldungen.
    for (let i = 0; i < 4; i++) report(`peer${i}`, 'owner');
    report('old0', 'owner');
    assert.deepEqual(decide(users.get('owner')!, countQualifiedReporters('owner', reports, users, 7, now), s, null, now), { action: 'skip-privileged' });
    console.log('ok: DISTINCT, nur reife bestätigte Melder, nur auf Zeit, nie Owner/Admin');
}
