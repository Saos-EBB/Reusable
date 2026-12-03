/*
 * Bildvarianten beim Build mit sharp, ausgeliefert per srcset/sizes
 * Wozu:      Ein 3000-px-Foto vom Kunden lädt am Handy Megabytes, obwohl 640 px reichen. Beim Build kleinere
 *            WebP-Varianten erzeugen; der Browser wählt per srcset/sizes selbst die passende.
 * Ablauf:    1. Nur Fotos (Bühne, Galerie); Logo/Icons sind klein und bleiben, wie sie sind.
 *            2. Je Breite (640, 960) eine WebP-Variante, nie hochskalieren (Breite >= Original → keine).
 *            3. Gleichnamige Datei des Kunden nie überschreiben.
 *            4. Varianten nur ins Build-Ziel (dist/), der Quellordner des Kunden bleibt unverändert.
 *            5. Im HTML: srcset mit Varianten + Original, sizes passend zum Layout, width/height des
 *               Originals gegen Layout-Sprünge.
 * Herkunft:  myWebLib skeletons/s2-product/web/images.ts (dort als Vite-Plugin: buildStart, Dev-Middleware,
 *            emitFile) und render.ts (photo()). Lizenz: sharp Apache-2.0, mitgeliefertes libvips LGPL-3.0;
 *            von Saos nur als Build-Werkzeug freigegeben (wird nicht ausgeliefert).
 * Braucht:   Node 22, npm i -D sharp.
 * Starten:   node bildvarianten-sharp-srcset.ts
 * Geprüft:   ja, am 2026-12-03 mit `node bildvarianten-sharp-srcset.ts` (Node 22.23, sharp 0.35.5) und
 *            tsc --noEmit --strict.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';

const BREITEN = [640, 960];
const SKALIERBAR = /\.(webp|jpe?g|png)$/i;

export type Bild = { breite: number; hoehe: number; varianten: { datei: string; breite: number }[] };

/** Erzeugt die Varianten von `src` (relativ zu quelle) in ziel und liefert Maße und Varianten. */
export async function bildVarianten(quelle: string, ziel: string, src: string): Promise<Bild | null> {
    if (!SKALIERBAR.test(src)) return null;
    const pfad = join(quelle, src);
    const { width, height } = await sharp(pfad).metadata();
    if (!width || !height) return null;
    const varianten: Bild['varianten'] = [];
    for (const w of BREITEN) {
        if (w >= width) continue; // nie hochskalieren
        const datei = src.replace(SKALIERBAR, `-${w}.webp`);
        if (existsSync(join(quelle, datei))) continue; // Datei des Kunden nicht überschreiben
        mkdirSync(dirname(join(ziel, datei)), { recursive: true });
        await sharp(pfad).resize({ width: w }).webp({ quality: 80 }).toFile(join(ziel, datei));
        varianten.push({ datei, breite: w });
    }
    return { breite: width, hoehe: height, varianten };
}

const esc = (s: string) => s.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Attribute für <img>: src, srcset, sizes, width, height. */
export function imgAttribute(src: string, bild: Bild | null, sizes: string): string {
    if (!bild) return `src="/${esc(src)}"`;
    const masse = ` width="${bild.breite}" height="${bild.hoehe}"`;
    if (!bild.varianten.length) return `src="/${esc(src)}"${masse}`;
    const set = [...bild.varianten.map((v) => `/${esc(v.datei)} ${v.breite}w`), `/${esc(src)} ${bild.breite}w`].join(', ');
    return `src="/${esc(src)}" srcset="${set}" sizes="${esc(sizes)}"${masse}`;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const quelle = mkdtempSync(join(tmpdir(), 'bilder-')), ziel = mkdtempSync(join(tmpdir(), 'dist-'));
    const foto = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#c8553d' } }).jpeg().toBuffer();
    mkdirSync(join(quelle, 'buehne'));
    writeFileSync(join(quelle, 'buehne/gross.jpg'), await foto(1600, 1000));
    writeFileSync(join(quelle, 'buehne/klein.jpg'), await foto(800, 500));

    const gross = await bildVarianten(quelle, ziel, 'buehne/gross.jpg');
    assert.deepEqual(gross?.varianten.map((v) => v.datei), ['buehne/gross-640.webp', 'buehne/gross-960.webp']);
    assert.equal((await sharp(join(ziel, 'buehne/gross-640.webp')).metadata()).width, 640);
    assert.equal(existsSync(join(quelle, 'buehne/gross-640.webp')), false, 'Quellordner bleibt unverändert');

    const klein = await bildVarianten(quelle, ziel, 'buehne/klein.jpg');
    assert.deepEqual(klein?.varianten.map((v) => v.breite), [640], 'keine 960er aus einem 800er Bild');

    const sizes = '(max-width: 700px) 100vw, 50vw';
    assert.equal(imgAttribute('buehne/gross.jpg', gross, sizes),
        'src="/buehne/gross.jpg" srcset="/buehne/gross-640.webp 640w, /buehne/gross-960.webp 960w, /buehne/gross.jpg 1600w" '
        + 'sizes="(max-width: 700px) 100vw, 50vw" width="1600" height="1000"');
    assert.equal(await bildVarianten(quelle, ziel, 'logo.svg'), null, 'SVG bleibt, wie es ist');
    console.log('ok: Varianten 640/960 nur nach dist, nie hochskaliert, srcset/sizes/width/height im HTML');
}
