/*
 * Doppelklick-Schutz: prozessweites Set laufender Schlüssel plus frisches Nachlesen
 *
 * Wozu:      Eine Aktion mit Außenwirkung (Mail senden, Zahlung auslösen) darf pro Datensatz nur einmal
 *            laufen. Der Status "gesendet" wird aber erst NACH dem Zustellen gesetzt. Kommen zwei Aufrufe
 *            kurz hintereinander (Doppelklick, zweiter Tab, Retry), sehen beide noch den alten Status
 *            und beide senden.
 * Ablauf:    1. Schlüssel bilden (`<id>/<art>`), in einem Set nachsehen: steht er drin -> sofort Fehler.
 *            2. Schlüssel eintragen. Zwischen Prüfen und Eintragen darf KEIN await stehen.
 *            3. Im geschützten Teil den Status FRISCH aus dem Speicher lesen (nicht dem übergebenen
 *               Objekt trauen) und abbrechen, wenn schon erledigt.
 *            4. Aktion ausführen, danach Status setzen.
 *            5. Schlüssel im `finally` entfernen, auch bei Fehler.
 * Herkunft:  eigenes Projekt (privat): lib/versand.ts (imVersand, versende, versendeUngesperrt)
 * Braucht:   nichts. Geprüft mit Node 22.
 * Starten:   node doppelversand-sperre.ts
 * Geprüft:   ja, am 2026-11-15 mit `node doppelversand-sperre.ts` und `tsc --noEmit --strict`
 *
 * Reicht NUR bei genau einem Prozess (lokales Tool, einzelne Server-Instanz). Bei mehreren Instanzen
 * braucht es die Sperre in der Datenbank: `UPDATE ... SET status='sending' WHERE id=$1 AND status='approved'`
 * und nur weitermachen, wenn eine Zeile getroffen wurde, oder eine Redis-Sperre (SET NX PX).
 */
import assert from 'node:assert/strict';

// ---- Die Sperre ------------------------------------------------------------------------------------
const running = new Set<string>(); // Modulvariable = eine Sperre für den ganzen Prozess

export class AlreadyRunningError extends Error { }

/**
 * Der zweite Aufruf wartet NICHT, sondern scheitert sofort. Das ist Absicht: Warten und dann doch
 * ausführen wäre genau der Doppelversand. Der Aufrufer (HTTP-Route) macht daraus ein 409.
 */
export async function exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    // has() und add() direkt hintereinander, synchron. JavaScript unterbricht hier nicht; erst ein await
    // dazwischen würde einem zweiten Aufruf die Lücke öffnen.
    if (running.has(key)) throw new AlreadyRunningError(`already running: ${key}`);
    running.add(key);
    try {
        return await fn();
    } finally {
        running.delete(key); // sonst wäre der Datensatz nach einem Fehler für immer gesperrt
    }
}

// ---- Verwendung ------------------------------------------------------------------------------------
type Status = 'approved' | 'sent';
interface Item { id: string; status: Status }

interface Store {
    get(id: string): Promise<Item | null>;
    update(id: string, patch: Partial<Item>): Promise<Item>;
}

export async function sendOnce(item: Item, store: Store, deliver: (item: Item) => Promise<void>): Promise<Item> {
    // Die Art gehört in den Schlüssel: Bewerbung und Nachfass zum selben Datensatz sperren sich nicht gegenseitig.
    return exclusive(`${item.id}/application`, async () => {
        // `item` kann aus einem Request stammen, der geladen wurde, bevor ein früherer Versand fertig war.
        // Die Sperre schützt nur gleichzeitige Aufrufe; gegen "nacheinander mit veralteten Daten" hilft
        // nur frisches Lesen.
        const current = await store.get(item.id);
        if (current?.status === 'sent') throw new Error('already sent');

        await deliver(item);                               // erst zustellen ...
        return store.update(item.id, { status: 'sent' });  // ... dann Status. Scheitert der Versand, bleibt alles beim Alten.
    });
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
async function demo() {
    const db = new Map<string, Item>([['a', { id: 'a', status: 'approved' }]]);
    const store: Store = {
        get: async (id) => (db.has(id) ? { ...db.get(id)! } : null),
        update: async (id, patch) => { const next = { ...db.get(id)!, ...patch }; db.set(id, next); return next; },
    };
    let delivered = 0;
    const slowDeliver = async () => { await new Promise((r) => setTimeout(r, 30)); delivered++; };

    // 1. Doppelklick: zwei Aufrufe mit demselben (noch "approved") Objekt
    const stale = (await store.get('a'))!;
    const results = await Promise.allSettled([sendOnce(stale, store, slowDeliver), sendOnce(stale, store, slowDeliver)]);
    assert.equal(results[0].status, 'fulfilled');
    assert.ok(results[1].status === 'rejected' && results[1].reason instanceof AlreadyRunningError);
    assert.equal(delivered, 1);

    // 2. Später, mit dem veralteten Objekt: Sperre ist frei, aber das frische Lesen hält es auf
    await assert.rejects(sendOnce(stale, store, slowDeliver), /already sent/);
    assert.equal(delivered, 1);

    // 3. Nach einem Fehler ist der Schlüssel wieder frei
    db.set('b', { id: 'b', status: 'approved' });
    const b = (await store.get('b'))!;
    await assert.rejects(sendOnce(b, store, async () => { throw new Error('smtp down'); }), /smtp down/);
    assert.equal((await store.get('b'))?.status, 'approved');
    assert.equal((await sendOnce(b, store, slowDeliver)).status, 'sent');
    assert.equal(running.size, 0);
    console.log('ok: zweiter Aufruf scheitert sofort, veraltetes Objekt wird erkannt, Sperre nach Fehler frei');
}

demo().catch((err) => { console.error(err); process.exit(1); });
