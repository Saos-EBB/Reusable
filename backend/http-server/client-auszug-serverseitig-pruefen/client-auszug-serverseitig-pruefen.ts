/*
 * Vom Client mitgeschickten Chat-Auszug serverseitig gegen echte Nachrichten prüfen, bis zur Freigabe privat halten
 * Wozu:      Nutzer können einen Ausschnitt aus ihrem Chat in einen Beitrag übernehmen (Meldung an die Moderation,
 *            öffentliches Zitat, "Highlight"). Der Client schickt den Ausschnitt als Text mit. Ohne Prüfung lässt
 *            sich darüber beliebiger Text, ein erfundenes Zitat oder ein fremder Chat als "Auszug" veröffentlichen.
 * Ablauf:    1. Format vom Client: eine Zeile pro Nachricht, "[Name]: Text".
 *            2. Server lädt die letzten N echten, nicht gelöschten Textnachrichten der Unterhaltung GENAU dieser
 *               beiden Beteiligten (nicht irgendeiner Unterhaltung, die der Client nennt).
 *            3. Jede Zeile muss zu einer Nachricht passen: Absendername gleich UND Text als Teilstring enthalten
 *               (Kürzen erlaubt, Umschreiben nicht). Leerer Auszug wird abgelehnt.
 *            4. Bis eine Moderation den Beitrag freigibt, sehen den Auszug nur Beteiligte und Admins; alle anderen
 *               bekommen null statt des Texts.
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/(intern)/(intern)
 *            (assertPassageFromOwnChat, Schwärzen vor der Freigabe). Dort prüft die Quelle nur den Text; die
 *            Prüfung des Absendernamens ist hier ergänzt, sonst ließe sich ein echter Satz der falschen Person
 *            in den Mund legen.
 * Braucht:   Node 22 für die Demo (Nachrichten im Speicher). Im Projekt das SQL unten.
 * Starten:   node client-auszug-serverseitig-pruefen.ts
 * Geprüft:   ja, am 2026-12-02 mit `node client-auszug-serverseitig-pruefen.ts` (Node 22.23) und tsc --noEmit
 *            --strict. Das SQL nur gelesen.
 */
import assert from 'node:assert/strict';

export const RECENT_MESSAGES_SQL = `
    SELECT m.content, p.nickname AS sender
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      JOIN profiles p ON p.user_id = m.sender_id
     WHERE ((c.user_a_id = $1 AND c.user_b_id = $2) OR (c.user_a_id = $2 AND c.user_b_id = $1))
       AND m.is_deleted = false AND m.content IS NOT NULL
     ORDER BY m.created_at DESC
     LIMIT 1000`;

type Msg = { sender: string; content: string };
export class BadPassage extends Error { readonly status = 400; }

export function assertPassageFromChat(passage: string, messages: Msg[]): void {
    const lines = passage.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) throw new BadPassage('Der Auszug ist leer.');
    for (const line of lines) {
        const m = /^\[([^\]]{1,64})\]: (.+)$/.exec(line);
        if (!m) throw new BadPassage('Jede Zeile braucht die Form "[Name]: Text".');
        const [, name, text] = m;
        if (!messages.some((msg) => msg.sender === name && msg.content.includes(text!.trim()))) {
            throw new BadPassage('Der Auszug stammt nicht aus eurer Unterhaltung.');
        }
    }
}

/** Ausgabe: vor der Freigabe nur für Beteiligte und Admins. */
export function visiblePassage(post: { passage: string; released: boolean; participants: string[] }, viewer: { id: string; admin: boolean }): string | null {
    if (post.released || viewer.admin || post.participants.includes(viewer.id)) return post.passage;
    return null;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const chat: Msg[] = [
        { sender: 'mia', content: 'Treffen wir uns morgen um acht am Bahnhof?' },
        { sender: 'tom', content: 'Geht klar, ich bringe die Karten mit.' },
    ];
    assertPassageFromChat('[mia]: Treffen wir uns morgen um acht am Bahnhof?\n[tom]: ich bringe die Karten mit.', chat);

    const rejects = (p: string) => assert.throws(() => assertPassageFromChat(p, chat), BadPassage, p);
    rejects('');                                                        // leer
    rejects('[mia]: Ich schulde Tom 500 Euro.');                         // erfunden
    rejects('[tom]: Treffen wir uns morgen um acht am Bahnhof?');        // echter Satz, falsche Person
    rejects('Treffen wir uns morgen');                                   // ohne Format
    rejects('[mia]: Treffen wir uns morgen um acht am Bahnhof?\n[mia]: und bring Geld mit'); // eine Zeile dazugedichtet

    const post = { passage: '[tom]: Geht klar', released: false, participants: ['u-mia', 'u-tom'] };
    assert.equal(visiblePassage(post, { id: 'u-tom', admin: false }), '[tom]: Geht klar');
    assert.equal(visiblePassage(post, { id: 'u-x', admin: true }), '[tom]: Geht klar');
    assert.equal(visiblePassage(post, { id: 'u-x', admin: false }), null);
    assert.equal(visiblePassage({ ...post, released: true }, { id: 'u-x', admin: false }), '[tom]: Geht klar');
    console.log('ok: nur echte Zeilen der richtigen Person, privat bis zur Freigabe');
}
