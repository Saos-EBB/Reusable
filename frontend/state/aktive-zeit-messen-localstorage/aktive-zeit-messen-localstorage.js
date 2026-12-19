/*
 * Aktive Zeit auf einer Seite messen und Hinweise nach X Minuten auslösen
 *
 * Wozu:      Eine Seite soll wissen, wie lange jemand sie insgesamt (über mehrere Besuche) wirklich
 *            vor sich hatte, und nach z. B. 2 und 5 Minuten einmalig einen Hinweis zeigen.
 *            Dazu ein kleines Befehls-Register, an das sich weitere Skripte (Easter Eggs) anhängen.
 * Ablauf:    1. Beim Start merkt sich der Timer den Zeitpunkt (nur wenn der Tab sichtbar ist).
 *            2. flush() zählt "jetzt - Startpunkt" auf den Wert in localStorage und setzt den Startpunkt neu.
 *               flush() läuft alle 10 s, bei visibilitychange und bei pagehide/beforeunload.
 *            3. Wird der Tab unsichtbar, wird nach dem flush() der Startpunkt gelöscht; erst beim
 *               Wiederkommen läuft die Uhr weiter.
 *            4. Ein zweiter Takt prüft die Schwellen. Jeder Hinweis hat einen eigenen "done"-Key.
 *            5. Zusatzskripte greifen über ein globales Objekt (window.pageKit) auf Befehle und Zeit zu.
 * Herkunft:  eigenes Projekt (privat): JavaScript/Playground.js, JavaScript/EggHello.js
 * Braucht:   nichts (Browser mit localStorage; die Demo läuft ab Node 22.3, in CommonJS- und ESM-Ordnern)
 * Starten:   node aktive-zeit-messen-localstorage.js   (Demo mit falscher Uhr)
 *            Im Browser: <script src="aktive-zeit-messen-localstorage.js"></script>, danach eigene Skripte.
 * Geprüft:   ja, am 2026-11-15 mit node aktive-zeit-messen-localstorage.js
 */
'use strict';

/* Keys an einer Stelle, mit Präfix, damit sie anderen Skripten derselben Domain nicht in die Quere kommen. */
const KEYS = { activeMs: 'page.activeMs', hintPrefix: 'page.hintDone.' };

/*
 * Der Timer bekommt Uhr, Speicher und "ist sichtbar?" hereingereicht. So lässt er sich ohne Browser prüfen.
 *
 * Fallstrick im Original: dort wurde bei visibilitychange nur gespeichert und der Startpunkt auf "jetzt"
 * gesetzt. Der 10-s-Takt zählte danach die Zeit im Hintergrund-Tab mit. Hier ist der Startpunkt null,
 * solange der Tab unsichtbar ist.
 */
function createActiveTimer({ storage, now, isVisible }) {
    let startedAt = isVisible() ? now() : null;

    function stored() {
        /* Number(null) wäre 0, Number('abc') NaN: beides auf 0 zurückführen. */
        const n = Number.parseInt(storage.getItem(KEYS.activeMs) ?? '0', 10);
        return Number.isFinite(n) && n > 0 ? n : 0;
    }

    function flush() {
        if (startedAt === null) return;
        const t = now();
        /* Immer frisch lesen und addieren, nie einen Gesamtwert aus dem Speicher des Skripts schreiben:
           sonst überschreiben sich zwei offene Tabs gegenseitig. */
        try { storage.setItem(KEYS.activeMs, String(stored() + (t - startedAt))); } catch { /* voll/gesperrt: Zeit geht verloren, Seite läuft weiter */ }
        startedAt = t;
    }

    return {
        flush,
        /* An visibilitychange hängen. */
        visibilityChanged() {
            if (isVisible()) { if (startedAt === null) startedAt = now(); }
            else { flush(); startedAt = null; }
        },
        /* Gespeichertes plus das noch nicht gespeicherte Stück. */
        total() { return stored() + (startedAt === null ? 0 : now() - startedAt); },
    };
}

/*
 * Hinweise: Liste aus { id, afterMs, run, until? }. Jeder läuft genau einmal, auch über Besuche hinweg,
 * weil "erledigt" in localStorage steht. `until` (optional) nimmt einen Hinweis zurück, sobald der Nutzer
 * das Gesuchte selbst gefunden hat.
 */
function createHints({ timer, storage, hints }) {
    return function check() {
        const total = timer.total();
        for (const hint of hints) {
            const doneKey = KEYS.hintPrefix + hint.id;
            if (total < hint.afterMs || storage.getItem(doneKey)) continue;
            if (hint.until && hint.until()) continue;
            try { storage.setItem(doneKey, '1'); } catch { /* dann eben beim nächsten Besuch noch einmal */ }
            hint.run();
        }
    };
}

/*
 * Befehls-Register als Erweiterungspunkt. Feste Befehle stehen in einer Map, Befehle mit Argument
 * werden als Regex angemeldet. Ein Interceptor fängt genau EINE nächste Eingabe ab (Rückfrage wie
 * "wie heißt du?"); er wird vor dem Aufruf gelöscht, damit er sich selbst neu setzen kann.
 */
function createCommands() {
    const exact = new Map();
    const patterns = [];
    let interceptor = null;

    return {
        register(name, fn) { exact.set(name.toLowerCase(), fn); },
        registerPattern(regex, fn) { patterns.push({ regex, fn }); },
        setInterceptor(fn) { interceptor = fn; },
        /* Gibt false zurück, wenn niemand den Befehl kennt; die Fehlermeldung macht der Aufrufer. */
        submit(raw) {
            const cmd = raw.trim();
            if (!cmd) return true;
            if (interceptor) {
                const fn = interceptor;
                interceptor = null;
                fn(cmd);
                return true;
            }
            const fn = exact.get(cmd.toLowerCase());
            if (fn) { fn(); return true; }
            for (const p of patterns) {
                const match = p.regex.exec(cmd);
                if (match) { p.fn(match); return true; }
            }
            return false;
        },
    };
}

/* ---------- Verdrahtung im Browser ---------- */
if (typeof document !== 'undefined') {
    const timer = createActiveTimer({
        storage: localStorage,
        now: () => Date.now(),
        isVisible: () => document.visibilityState === 'visible',
    });
    const commands = createCommands();
    const check = createHints({
        timer,
        storage: localStorage,
        hints: [
            { id: 'flicker', afterMs: 2 * 60_000, run: () => document.body.classList.add('hint-flicker') },
            { id: 'text', afterMs: 5 * 60_000, run: () => document.body.classList.add('hint-text') },
        ],
    });

    setInterval(timer.flush, 10_000);   /* Absturz oder Akku leer kostet höchstens 10 s */
    setInterval(check, 5_000);
    document.addEventListener('visibilitychange', timer.visibilityChanged);
    /* pagehide feuert auch am Handy und beim Wechsel in den bfcache; beforeunload dort oft nicht. */
    window.addEventListener('pagehide', timer.flush);
    window.addEventListener('beforeunload', timer.flush);

    /* Plugin-Muster: Zusatzskripte werden NACH dieser Datei geladen und hängen sich hier ein, z. B.
         window.pageKit.commands.register('hello world', () => { ... });
       So braucht ein neues Easter Egg keine Änderung an dieser Datei. */
    window.pageKit = { commands, activeMs: timer.total };
}

/* ---------- Demo unter Node: falsche Uhr, falscher Speicher ---------- */
/* Wächter ohne require.main: der gilt nur für CommonJS, in einem Ordner mit "type": "module" liefe die Demo sonst
   still nicht. Stattdessen: kein document (Node) und die Datei ist das Startskript (process.argv[1]).
   process.getBuiltinModule gibt es ab Node 22.3 in CommonJS und ESM. */
const isNodeMain = typeof document === 'undefined' && typeof process !== 'undefined'
    && /aktive-zeit-messen-localstorage\.js$/.test(process.argv[1] ?? '');
if (isNodeMain) {
    const assert = process.getBuiltinModule('node:assert/strict');
    const data = new Map();
    const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) };
    let clock = 0;
    let visible = true;
    const timer = createActiveTimer({ storage, now: () => clock, isVisible: () => visible });

    clock = 10_000; timer.flush();
    assert.equal(timer.total(), 10_000);

    /* Tab 60 s im Hintergrund: zählt nicht. */
    clock = 15_000; visible = false; timer.visibilityChanged();
    clock = 75_000; timer.flush();
    visible = true; timer.visibilityChanged();
    clock = 80_000;
    assert.equal(timer.total(), 20_000);

    /* Zweiter Besuch: neuer Timer, gleicher Speicher, Zeit läuft weiter. */
    timer.flush();
    const second = createActiveTimer({ storage, now: () => clock, isVisible: () => true });
    assert.equal(second.total(), 20_000);

    const fired = [];
    let found = false;
    const check = createHints({ timer: second, storage, hints: [
        { id: 'a', afterMs: 30_000, run: () => fired.push('a') },
        { id: 'b', afterMs: 30_000, until: () => found, run: () => fired.push('b') },
    ] });
    check(); assert.deepEqual(fired, []);
    found = true; clock += 15_000; check(); check();
    assert.deepEqual(fired, ['a']);          /* einmal, und 'b' entfällt */

    const commands = createCommands();
    const out = [];
    commands.register('hello', () => { out.push('who?'); commands.setInterceptor((name) => out.push('hi ' + name)); });
    commands.registerPattern(/^add\s+(\d+)$/i, (m) => out.push(Number(m[1]) + 1));
    assert.equal(commands.submit('HELLO'), true);
    assert.equal(commands.submit('add 4'), true);     /* geht an den Interceptor, nicht an add */
    assert.equal(commands.submit('add 4'), true);
    assert.equal(commands.submit('nope'), false);
    assert.deepEqual(out, ['who?', 'hi add 4', 5]);
    console.log('ok: Zeit, Hinweise und Befehle wie erwartet');
}
