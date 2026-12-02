/*
 * Fremdes HTML nur bereinigt einfügen (DOMPurify mit enger Erlaubnisliste)
 *
 * Wozu:      Inhalte von Nutzern oder aus fremden Quellen (Markdown-Ausgabe, Beiträge, Beschreibungen aus einem CMS)
 *            als HTML anzeigen, ohne dass darin Skripte laufen (XSS). Solange Text reicht: textContent oder escapen,
 *            dann braucht es das hier nicht.
 * Ablauf:    1. Eine EIGENE DOMPurify-Instanz anlegen (Hooks sind pro Instanz; so bleibt die globale unberührt).
 *            2. Nur wenige Tags erlauben (Absätze, Listen, fett/kursiv, Links, Code, Zitate), an Attributen nur href.
 *            3. Links nur mit http, https oder mailto; jeder Link bekommt rel="noopener noreferrer nofollow ugc"
 *               und öffnet in neuem Tab.
 *            4. Ergebnis per innerHTML einsetzen. Immer direkt vor dem Einsetzen bereinigen, nie gespeichertes
 *               "schon bereinigtes" HTML ungeprüft vertrauen.
 * Herkunft:  Bibliothek DOMPurify (cure53), doppelt lizenziert, hier unter Apache-2.0 genutzt; Konfiguration eigen.
 *            Bei Auslieferung in die NOTICE.md der Seite: "dompurify, Apache-2.0, © Cure53 und Mitwirkende".
 * Braucht:   dompurify (im Browser); für die Demo in Node zusätzlich jsdom (MIT). Geprüft mit dompurify 3.5.1,
 *            jsdom 31.0.1, Node 22.23.
 * Starten:   npm i dompurify jsdom && node nutzer-html-bereinigen-dompurify.ts
 * Geprüft:   ja, am 2026-12-02 mit `node nutzer-html-bereinigen-dompurify.ts` (gibt 'ok') und
 *            `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck --lib es2022,dom`.
 *            Nicht im echten Browser gelaufen.
 */
import createDOMPurify, { type WindowLike } from 'dompurify';

const ALLOWED_TAGS = ['p', 'br', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'a', 'blockquote', 'code', 'pre'];
const ALLOWED_ATTR = ['href'];
// Nur diese Link-Ziele. Alles andere (javascript:, data:, vbscript:, relative Tricks) fliegt raus.
const SAFE_URL = /^(?:https?:|mailto:)/i;

/** Liefert eine Funktion html → bereinigtes html. `win` ist im Browser `window`, in Node ein jsdom-Fenster. */
export function createHtmlCleaner(win: WindowLike) {
    const purify = createDOMPurify(win);

    purify.addHook('afterSanitizeAttributes', (node) => {
        if (node.nodeName !== 'A') return;
        const href = node.getAttribute('href') ?? '';
        if (!SAFE_URL.test(href)) node.removeAttribute('href'); // Text bleibt, Link wird tot
        node.setAttribute('rel', 'noopener noreferrer nofollow ugc');
        node.setAttribute('target', '_blank');
    });

    return (dirty: string): string =>
        purify.sanitize(dirty, {
            ALLOWED_TAGS,
            ALLOWED_ATTR,
            ALLOW_DATA_ATTR: false,
            ALLOWED_URI_REGEXP: SAFE_URL,
        });
}

// Beispiel im Browser:
//   const clean = createHtmlCleaner(window);
//   box.innerHTML = clean(post.html);

// ---------- Demo in Node mit jsdom ----------

async function demo() {
    // dynamisch importiert, damit die Datei im Browser-Bundle ohne node:-Module auskommt
    const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default;
    const { JSDOM } = await import('jsdom');
    const clean = createHtmlCleaner(new JSDOM('').window as unknown as WindowLike);

    // Erlaubtes bleibt
    assert.equal(clean('<p>Hallo <strong>Welt</strong></p>'), '<p>Hallo <strong>Welt</strong></p>');
    assert.equal(
        clean('<a href="https://example.com">Link</a>'),
        '<a href="https://example.com" rel="noopener noreferrer nofollow ugc" target="_blank">Link</a>',
    );

    // Typische Angriffe: nichts Ausführbares bleibt übrig
    const attacks = [
        '<img src=x onerror="alert(1)">',
        '<svg onload="alert(1)"></svg>',
        '<script>alert(1)</script>',
        '<iframe src="https://evil.example"></iframe>',
        '<a href="javascript:alert(1)">klick</a>',
        '<a href=" JaVaScRiPt:alert(1)">klick</a>',
        '<a href="data:text/html,<script>alert(1)</script>">klick</a>',
        '<p style="background:url(javascript:alert(1))" onclick="alert(1)">x</p>',
        '<form action="https://evil.example"><input name="pw"></form>',
        '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
    ];
    for (const a of attacks) {
        const out = clean(a);
        assert.doesNotMatch(out, /<(script|img|svg|iframe|form|input|style|math)\b|on\w+=|javascript:|data:/i, `${a} → ${out}`);
    }
    // Ein Link mit verbotenem Ziel verliert nur das href, der Text bleibt lesbar
    assert.equal(
        clean('<a href="javascript:alert(1)">klick</a>'),
        '<a rel="noopener noreferrer nofollow ugc" target="_blank">klick</a>',
    );

    console.log('ok');
}

if (import.meta.url === `file://${process.argv[1]}`) await demo();
