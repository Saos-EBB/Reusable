/*
 * Admin-Eingriffe: Audit-Zeile best-effort mit Ergebnis, Übernahme-Regel am Zielkonto
 * Wozu:      Admins können Konten anderer ändern: Mailadresse setzen, Passwort-Reset auslösen, sperren. Zwei
 *            davon (Mail ändern, Reset an die neue Mail schicken) sind zusammen eine Konto-Übernahme. Ohne Regel
 *            übernimmt ein Admin den Owner, und ohne Protokoll weiß hinterher niemand, wer es war.
 * Ablauf:    1. assertMayTakeOver(rolle des Handelnden, Zielkonto): Owner-Konten nie, Admin-Konten nur durch den
 *               Owner. Gilt für jede Aktion, die Zugang verschafft (Mail, Passwort, 2FA zurücksetzen, sperren).
 *            2. Aktion ausführen. Hängt ein externer Schritt dran (Mailversand), dessen Ergebnis festhalten.
 *            3. audit(): eine Zeile (wer, was, an wem, Details) mit dem ERGEBNIS im Aktionsnamen
 *               ("password_reset_sent" / "password_reset_failed"). Best-effort: scheitert das Schreiben (Tabelle
 *               fehlt nach einem alten Volume, DB kurz weg), bleibt die Aktion gültig, der Fehler steht im Log.
 *            4. Die Antwort sagt dem Admin, ob der Versand geklappt hat, statt immer "gesendet".
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/core/admin/admin.service.ts (audit,
 *            assertMayTakeOver, sendPasswordReset)
 * Braucht:   Node 22 für die Demo (Store, Mail und Audit-Tabelle im Speicher). Im Projekt: PostgreSQL, Tabelle
 *            siehe AUDIT_SQL; bewusst ohne Lese-Endpunkt (nur per SQL einsehbar, nicht vom Admin selbst löschbar).
 * Starten:   node admin-eingriffe-audit-und-uebernahmeschutz.ts
 * Geprüft:   ja, am 2026-12-02 mit `node admin-eingriffe-audit-und-uebernahmeschutz.ts` (Node 22.23) und
 *            tsc --noEmit --strict. AUDIT_SQL nur gelesen.
 *
 * Bewusst so:
 * - Best-effort statt in derselben Transaktion: das Protokoll soll eine Aktion nicht verhindern. Wer Revisions-
 *   sicherheit braucht (Finanzen, Gesundheit), schreibt die Zeile IN der Transaktion und lässt die Aktion bei
 *   Fehler scheitern.
 * - Keine Geheimnisse in details (kein Token, keine neue Mailadresse im Klartext, höchstens ein Hash).
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

export const AUDIT_SQL = `
    CREATE TABLE admin_audit_log (
        id             bigserial PRIMARY KEY,
        actor_id       uuid NOT NULL,
        action         text NOT NULL,           -- mit Ergebnis: password_reset_sent | password_reset_failed | email_changed …
        target_user_id uuid,
        details        jsonb,
        created_at     timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX ON admin_audit_log (target_user_id, created_at DESC);
    -- Die App-Rolle darf nur einfügen: REVOKE UPDATE, DELETE ON admin_audit_log FROM app_user;`;

type Role = 'user' | 'admin' | 'owner';
type User = { id: string; role: Role; email: string | null; resetHash?: string };
export class Forbidden extends Error { readonly status = 403; }

/** Wer darf ein Konto "übernehmen" (Zugang verschaffen)? */
export function assertMayTakeOver(actorRole: Role, target: User): void {
    if (target.role === 'owner') throw new Forbidden('Owner-Konten können hier nicht geändert werden.');
    if (target.role === 'admin' && actorRole !== 'owner') throw new Forbidden('Nur der Owner kann Admin-Konten ändern.');
}

type AuditRow = { actorId: string; action: string; targetUserId: string | null; details: Record<string, unknown> | null };

export class AdminService {
    // Felder ausgeschrieben statt Parameter-Properties: `node datei.ts` entfernt nur Typen.
    private readonly users: Map<string, User>;
    private readonly insertAudit: (row: AuditRow) => Promise<void>;   // INSERT INTO admin_audit_log …
    private readonly sendMail: (to: string, token: string) => Promise<void>;
    private readonly log: (msg: string) => void;
    constructor(users: Map<string, User>, insertAudit: (row: AuditRow) => Promise<void>,
        sendMail: (to: string, token: string) => Promise<void>, log: (msg: string) => void = console.error) {
        this.users = users;
        this.insertAudit = insertAudit;
        this.sendMail = sendMail;
        this.log = log;
    }

    private async audit(actorId: string, action: string, targetUserId: string | null, details?: Record<string, unknown>) {
        try {
            await this.insertAudit({ actorId, action, targetUserId, details: details ?? null });
        } catch (err) {
            // Best-effort: Aktion bleibt gültig, der Ausfall des Protokolls ist sichtbar.
            this.log(`Audit-Log ${action} (${actorId} → ${targetUserId}) nicht geschrieben: ${(err as Error).message}`);
        }
    }

    async sendPasswordReset(actor: { id: string; role: Role }, userId: string): Promise<{ sent: boolean; message: string }> {
        const user = this.users.get(userId);
        if (!user) throw new Error('Benutzer nicht gefunden');
        assertMayTakeOver(actor.role, user);

        const token = randomBytes(32).toString('hex');
        user.resetHash = createHash('sha256').update(token).digest('hex');   // nur der Hash wird gespeichert
        let sent = false;
        if (user.email) {
            try {
                await this.sendMail(user.email, token);
                sent = true;
            } catch (err) {
                this.log(`Reset-Mail an ${userId} fehlgeschlagen: ${(err as Error).message}`);
            }
        }
        await this.audit(actor.id, sent ? 'password_reset_sent' : 'password_reset_failed', userId,
            sent ? undefined : { reason: user.email ? 'mail_error' : 'no_email' });
        return { sent, message: sent ? 'Passwort-Reset-Link wurde gesendet' : 'Passwort-Reset-Link konnte nicht gesendet werden' };
    }
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const users = new Map<string, User>([
        ['o', { id: 'o', role: 'owner', email: 'owner@example.org' }],
        ['a1', { id: 'a1', role: 'admin', email: 'a1@example.org' }],
        ['a2', { id: 'a2', role: 'admin', email: 'a2@example.org' }],
        ['u', { id: 'u', role: 'user', email: 'u@example.org' }],
        ['nomail', { id: 'nomail', role: 'user', email: null }],
    ]);
    const audit: AuditRow[] = [];
    let auditDown = false, mailDown = false;
    const logs: string[] = [];
    const svc = new AdminService(users,
        async (row) => { if (auditDown) throw new Error('relation "admin_audit_log" does not exist'); audit.push(row); },
        async () => { if (mailDown) throw new Error('Mail-API 503'); },
        (m) => logs.push(m));
    const admin = { id: 'a1', role: 'admin' as const }, owner = { id: 'o', role: 'owner' as const };

    // Übernahme-Regel
    await assert.rejects(svc.sendPasswordReset(admin, 'o'), Forbidden);
    await assert.rejects(svc.sendPasswordReset(owner, 'o'), Forbidden, 'auch der Owner nicht über diesen Weg');
    await assert.rejects(svc.sendPasswordReset(admin, 'a2'), Forbidden);
    assert.equal((await svc.sendPasswordReset(owner, 'a2')).sent, true);
    assert.equal((await svc.sendPasswordReset(admin, 'u')).sent, true);
    assert.equal(audit.length, 2, 'abgelehnte Versuche ändern nichts (Ablehnung steht im Zugriffslog)');

    // Ergebnis im Aktionsnamen
    mailDown = true;
    assert.deepEqual(await svc.sendPasswordReset(admin, 'u'), { sent: false, message: 'Passwort-Reset-Link konnte nicht gesendet werden' });
    mailDown = false;
    await svc.sendPasswordReset(admin, 'nomail');
    assert.deepEqual(audit.map((r) => r.action), ['password_reset_sent', 'password_reset_sent', 'password_reset_failed', 'password_reset_failed']);
    assert.deepEqual(audit.at(-1)!.details, { reason: 'no_email' });

    // Audit-Tabelle fehlt: Aktion gelingt trotzdem, der Fehler steht im Log.
    auditDown = true;
    assert.equal((await svc.sendPasswordReset(admin, 'u')).sent, true);
    assert.match(logs.at(-1)!, /Audit-Log password_reset_sent \(a1 → u\) nicht geschrieben/);
    console.log('ok: Owner nie, Admins nur durch Owner, Audit mit Ergebnis und best-effort');
}
