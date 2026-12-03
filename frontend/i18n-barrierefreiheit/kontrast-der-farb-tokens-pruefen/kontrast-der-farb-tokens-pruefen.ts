/*
 * Kontrast der Farb-Tokens nach WCAG 2.1 prüfen, bevor eine Kundenfarbe live geht
 * Wozu:      Kunden wählen Farben nach Gefühl. Hellgrau auf Beige sieht schick aus und ist für viele nicht
 *            lesbar. Die Prüfung läuft beim Laden der Konfiguration bzw. im Test, nicht erst im Browser.
 * Ablauf:    1. Relative Luminanz je Farbe (sRGB linearisieren, gewichten 0,2126 / 0,7152 / 0,0722).
 *            2. Kontrast = (heller + 0,05) / (dunkler + 0,05), zwischen 1:1 und 21:1.
 *            3. Nur Paare prüfen, die das CSS wirklich als Text auf Fläche nutzt (Liste PAARE anpassen).
 *            4. AA: normaler Text 4,5:1, große Schrift (ab 24 px oder 18,66 px fett) 3:1.
 *            5. Nur Hex-Farben; var(--x), rgb() usw. werden übersprungen statt falsch bewertet.
 * Herkunft:  myWebLib packages/core/src/contrast.ts (prüft dort die Tokens aus client.json beim Build).
 *            Formel: https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio
 * Braucht:   Node 22, keine Pakete.
 * Starten:   node kontrast-der-farb-tokens-pruefen.ts
 * Geprüft:   ja, am 2026-12-03 mit `node kontrast-der-farb-tokens-pruefen.ts` (Node 22.23) und
 *            tsc --noEmit --strict. Vergleichswerte: Schwarz/Weiß 21:1, #767676 auf Weiß 4,54:1
 *            (kleinstes Grau, das auf Weiß AA schafft).
 */
import assert from 'node:assert/strict';

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function luminanz(hex: string): number {
    let h = hex.slice(1);
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function kontrast(a: string, b: string): number {
    const [hell, dunkel] = [luminanz(a), luminanz(b)].sort((x, y) => y - x);
    return (hell + 0.05) / (dunkel + 0.05);
}

// [Text-Token, Flächen-Token, Mindestkontrast]
export const PAARE: [string, string, number][] = [
    ['fg', 'bg', 4.5], ['muted', 'bg', 4.5], ['accent-fg', 'accent', 4.5],
    ['heading', 'bg', 3], // nur große Überschriften
];

/** Fehlertexte für zu schwache Paare, leer wenn alles lesbar ist. */
export function kontrastProbleme(tokens: Record<string, string>, paare = PAARE): string[] {
    const out: string[] = [];
    for (const [text, flaeche, min] of paare) {
        const a = tokens[text], b = tokens[flaeche];
        if (!a || !b || !HEX.test(a) || !HEX.test(b)) continue;
        const k = kontrast(a, b);
        if (k < min) out.push(`${text} (${a}) auf ${flaeche} (${b}): ${k.toFixed(2)}:1, nötig ${min}:1`);
    }
    return out;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    assert.equal(kontrast('#000', '#ffffff'), 21);
    assert.equal(kontrast('#767676', '#fff').toFixed(2), '4.54');
    assert.equal(kontrast('#777777', '#fff') < 4.5, true, '#777 auf Weiß reicht knapp nicht');

    const probleme = kontrastProbleme({ fg: '#222', bg: '#f5efe6', muted: '#9a9a8f', accent: '#c8553d', 'accent-fg': '#fff', heading: 'var(--x)' });
    assert.equal(probleme.length, 2);
    assert.match(probleme[0], /^muted \(#9a9a8f\) auf bg/);
    assert.match(probleme[1], /^accent-fg \(#fff\) auf accent/);
    console.log(probleme.join('\n'));
    console.log('ok: Formel stimmt mit Vergleichswerten, schwache Paare gefunden, var() übersprungen');
}
