/*
 * /.well-known/security.txt nach RFC 9116: wohin mit gefundenen Sicherheitslücken
 * Wozu:      Wer eine Lücke findet, sucht unter /.well-known/security.txt nach einer Adresse. Fehlt die Datei,
 *            wird gar nicht oder öffentlich gemeldet.
 * Ablauf:    1. Pflicht: `Contact` (mailto: oder https:) und `Expires` (RFC 3339, empfohlen unter einem Jahr).
 *            2. Statisch: Datei nach public/.well-known/security.txt, Expires von Hand setzen und einen Termin
 *               zum Erneuern eintragen. Abgelaufen = für Scanner ungültig.
 *            3. Dynamisch (hier): die Datei bei jedem Abruf bauen, Expires = heute + 180 Tage, läuft also nie ab.
 *            4. Contact = Adresse des Dienstleisters, nicht des Kunden: Meldungen gehen zuerst an ihn, er prüft
 *               und gibt weiter (Kunden sind oft nicht technisch). In myWebLib aus SECURITY_EMAIL in der .env.
 *            5. Ohne echte Adresse (Variable leer, Platzhalter) 404 statt einer Datei ohne Contact.
 *            6. Nur über https, text/plain; charset=utf-8. `Canonical` ist optional und fehlt hier.
 * Herkunft:  myWebLib (PR #40, #42): skeletons/s3-shop/frontend/lib/site/security-txt.ts, app/.well-known/security.txt/route.ts;
 *            Vorlage webLab/design/security.txt.template. Grundlage RFC 9116.
 * Braucht:   Node 22. Next.js (App Router) nur für die Route unten.
 * Starten:   node security-txt.ts
 * Geprüft:   ja, am 2026-12-03 mit `node security-txt.ts` (Node 22.23) und tsc --noEmit --strict; die Route
 *            in myWebLib S3/S4 per `next dev`: 200 mit Adresse, 404 ohne.
 *
 * Next.js-Route: app/.well-known/security.txt/route.ts
 *   export const dynamic = 'force-dynamic'
 *   export function GET() {
 *     const body = securityTxt(process.env.SECURITY_EMAIL ?? '')
 *     if (!body) return new Response('Not Found', { status: 404 })
 *     return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } })
 *   }
 */
import assert from 'node:assert/strict';

export function securityTxt(email: string, now = new Date()): string | null {
    if (!email.includes('@')) return null;
    const expires = new Date(now.getTime() + 180 * 24 * 60 * 60 * 1000);
    expires.setUTCHours(0, 0, 0, 0);
    return [
        `Contact: mailto:${email}`,
        `Expires: ${expires.toISOString().replace('.000Z', 'Z')}`,
        'Preferred-Languages: de, en',
        '',
    ].join('\n');
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    assert.equal(securityTxt('kontakt@example.com', new Date('2026-12-03T15:00:00Z')),
        'Contact: mailto:kontakt@example.com\nExpires: 2027-06-01T00:00:00Z\nPreferred-Languages: de, en\n');
    assert.equal(securityTxt(''), null);
    assert.equal(securityTxt('<EMAIL>'), null);
    console.log('ok: Pflichtfelder, Expires unter einem Jahr, ohne Adresse keine Datei');
}
