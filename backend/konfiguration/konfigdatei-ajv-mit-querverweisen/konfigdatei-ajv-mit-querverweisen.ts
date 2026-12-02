/*
 * Konfig-JSON prüfen: JSON-Schema (Ajv, allErrors) plus Querverweise, SKU-Kollisionen und Varianten als Kreuzprodukt
 * Wozu:      Eine Seite/ein Shop wird aus einer JSON-Datei pro Kunde gebaut (Produkte, Optionen, Seitenschritte).
 *            Ein JSON-Schema fängt Tippfehler in Feldern und Typen, aber nicht "Schritt 3 verweist auf Produkt
 *            'mug-xl', das es nicht gibt" oder "zwei Produkte ergeben dieselbe SKU". Solche Fehler fallen sonst
 *            erst im Checkout auf. Ziel: beim Start bzw. Build ALLE Fehler auf einmal, mit Pfad, dann Abbruch.
 * Ablauf:    1. Ajv mit allErrors: alle Schema-Fehler sammeln, nicht nur den ersten.
 *            2. Danach Querverweise im Code prüfen: Seiten-Produkt existiert, Options-Blöcke verweisen auf Optionen
 *               des Produkts, Produktlisten auf vorhandene Slugs, Sprungziele auf vorhandene Schritte, Theme-Token
 *               in Optionswerten existieren.
 *            3. Varianten = Kreuzprodukt aller Optionswerte; SKU = slug-wert1-wert2. SKUs über ALLE Produkte
 *               eindeutig (Produkt "cup-large" ohne Option und "cup" mit Wert "large" ergeben beide "cup-large").
 *            4. Ein Test hält das Enum im Schema und die Konstante im TS-Code synchron.
 *            5. Ein Fehler-Objekt mit allen Funden, eine Zeile pro Fund.
 * Herkunft:  myWebLib: packages/core/src/client.ts (validateClient), packages/core/src/derive.ts (variants),
 *            packages/core/src/core.test.ts (Enum-Synchron-Test). Beispieldaten hier neutral erfunden.
 * Braucht:   Node 22, npm-Paket ajv 8.
 * Starten:   npm i ajv && node konfigdatei-ajv-mit-querverweisen.ts
 * Geprüft:   ja, am 2026-12-02 mit `node konfigdatei-ajv-mit-querverweisen.ts` (Node 22.23, ajv 8) und
 *            tsc --noEmit --strict.
 *
 * Hinweise:
 * - Schema als eigene Datei (config.schema.json) ablegen: Editoren (VS Code "$schema") geben dann beim
 *   Bearbeiten schon Hinweise. Hier inline, damit die Datei für sich läuft.
 * - additionalProperties: false überall, sonst wird "prodcuts" (Tippfehler) still ignoriert.
 */
import assert from 'node:assert/strict';
import { Ajv } from 'ajv';

export const BLOCK_TYPES = ['text', 'options', 'products', 'buy'] as const;

const schema = {
    type: 'object', additionalProperties: false, required: ['theme', 'products', 'page'],
    properties: {
        theme: { type: 'object', additionalProperties: false, required: ['tokens'],
            properties: { tokens: { type: 'object', additionalProperties: { type: 'string', pattern: '^[^;{}<>]*$' } } } },
        products: { type: 'array', minItems: 1, items: {
            type: 'object', additionalProperties: false, required: ['slug', 'name', 'priceCents'],
            properties: {
                slug: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' },
                name: { type: 'string', minLength: 1 },
                priceCents: { type: 'integer', minimum: 0 },
                options: { type: 'array', items: {
                    type: 'object', additionalProperties: false, required: ['key', 'values'],
                    properties: {
                        key: { type: 'string', pattern: '^[a-z]+$' },
                        values: { type: 'array', minItems: 1, items: {
                            type: 'object', additionalProperties: false, required: ['value', 'label'],
                            properties: {
                                value: { type: 'string', pattern: '^[a-z0-9]+$' },
                                label: { type: 'string' },
                                priceDeltaCents: { type: 'integer' },
                                tokens: { type: 'object', additionalProperties: { type: 'string' } },
                            } } },
                    } } },
            } } },
        page: { type: 'object', additionalProperties: false, required: ['product', 'steps'],
            properties: {
                product: { type: 'string' },
                steps: { type: 'array', minItems: 1, items: {
                    type: 'object', additionalProperties: false,
                    properties: { blocks: { type: 'array', items: {
                        type: 'object', required: ['type'],
                        properties: {
                            type: { enum: [...BLOCK_TYPES] },
                            option: { type: 'string' },
                            items: { type: 'array', items: { type: 'string' } },
                            jump: { type: 'integer', minimum: 0 },
                        } } } } } },
            } },
    },
} as const;

type OptionValue = { value: string; label: string; priceDeltaCents?: number; tokens?: Record<string, string> };
type Product = { slug: string; name: string; priceCents: number; options?: { key: string; values: OptionValue[] }[] };
type Block = { type: (typeof BLOCK_TYPES)[number]; option?: string; items?: string[]; jump?: number };
export type Config = { theme: { tokens: Record<string, string> }; products: Product[]; page: { product: string; steps: { blocks?: Block[] }[] } };
export type Variant = { sku: string; attributes: Record<string, string>; priceCents: number };

export class ConfigError extends Error {}

const check = new Ajv({ allErrors: true }).compile(schema);

/** Jede Kombination der Optionen ist eine Variante. Ohne Optionen: eine Variante mit SKU = slug. */
export function variants(p: Product): Variant[] {
    let out: Variant[] = [{ sku: p.slug, attributes: {}, priceCents: p.priceCents }];
    for (const o of p.options ?? []) {
        out = out.flatMap((v) => o.values.map((val) => ({
            sku: `${v.sku}-${val.value}`,
            attributes: { ...v.attributes, [o.key]: val.value },
            priceCents: v.priceCents + (val.priceDeltaCents ?? 0),
        })));
    }
    return out;
}

export function validateConfig(data: unknown): Config {
    if (!check(data)) {
        const lines = (check.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`);
        throw new ConfigError(`config ungültig:\n  ${lines.join('\n  ')}`);
    }
    const c = data as Config;
    const errs: string[] = [];
    const product = c.products.find((p) => p.slug === c.page.product);
    if (!product) errs.push(`page.product "${c.page.product}" gibt es nicht in products`);

    const slugs = new Set<string>();
    const skus = new Set<string>();
    for (const p of c.products) {
        if (slugs.has(p.slug)) errs.push(`Produkt-slug doppelt: ${p.slug}`);
        slugs.add(p.slug);
        const keys = new Set<string>();
        for (const o of p.options ?? []) {
            if (keys.has(o.key)) errs.push(`${p.slug}: Option doppelt: ${o.key}`);
            keys.add(o.key);
            if (new Set(o.values.map((v) => v.value)).size !== o.values.length) errs.push(`${p.slug}.${o.key}: Wert doppelt`);
            for (const v of o.values) for (const k of Object.keys(v.tokens ?? {})) {
                if (!Object.hasOwn(c.theme.tokens, k)) errs.push(`${p.slug}.${o.key}.${v.value}: Token "${k}" gibt es nicht in theme.tokens`);
            }
        }
        for (const v of variants(p)) {
            if (v.priceCents < 50) errs.push(`${v.sku}: Preis unter 0,50 (Zahlungsanbieter lehnen das ab)`);
            if (skus.has(v.sku)) errs.push(`SKU doppelt: ${v.sku}`);
            skus.add(v.sku);
        }
    }
    c.page.steps.forEach((s, i) => {
        for (const b of s.blocks ?? []) {
            if (b.type === 'options' && !product?.options?.some((o) => o.key === b.option)) errs.push(`page.steps[${i}]: Option "${b.option}" fehlt am Produkt`);
            if (b.type === 'products') for (const slug of b.items ?? []) if (!slugs.has(slug)) errs.push(`page.steps[${i}]: Produkt "${slug}" gibt es nicht`);
            if (b.type === 'buy' && b.jump !== undefined && b.jump >= c.page.steps.length) errs.push(`page.steps[${i}]: jump ${b.jump} gibt es nicht`);
        }
    });
    if (errs.length) throw new ConfigError(`config ungültig:\n  ${errs.join('\n  ')}`);
    return c;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const good: Config = {
        theme: { tokens: { accent: '#c33', bg: '#fff', stone: '#888' } },
        products: [
            { slug: 'cup', name: 'Tasse', priceCents: 1800, options: [
                { key: 'size', values: [{ value: 's', label: 'Klein' }, { value: 'l', label: 'Groß', priceDeltaCents: 400 }] },
                { key: 'glaze', values: [{ value: 'white', label: 'Weiß' }, { value: 'grey', label: 'Grau', tokens: { accent: '#555' } }] },
            ] },
            { slug: 'plate', name: 'Teller', priceCents: 2400 },
        ],
        page: { product: 'cup', steps: [
            { blocks: [{ type: 'text' }] },
            { blocks: [{ type: 'options', option: 'size' }, { type: 'options', option: 'glaze' }] },
            { blocks: [{ type: 'products', items: ['plate'] }, { type: 'buy', jump: 1 }] },
        ] },
    };
    validateConfig(good);
    // Kreuzprodukt: 2 × 2 = 4 Varianten, Aufpreis wird addiert.
    assert.deepEqual(variants(good.products[0]!).map((v) => `${v.sku}:${v.priceCents}`),
        ['cup-s-white:1800', 'cup-s-grey:1800', 'cup-l-white:2200', 'cup-l-grey:2200']);

    // Schema-Fehler: alle auf einmal (Tippfehler im Feld, falscher Typ, unbekannter Block-Typ).
    const bad1 = structuredClone(good) as any;
    bad1.prodcuts = [];
    bad1.products[1].priceCents = '24';
    bad1.page.steps[0].blocks[0].type = 'video';
    try { validateConfig(bad1); assert.fail('hätte werfen müssen'); } catch (e) {
        assert.ok(e instanceof ConfigError);
        const text = (e as Error).message;
        assert.match(text, /must NOT have additional properties/);
        assert.match(text, /\/products\/1\/priceCents must be integer/);
        assert.match(text, /\/page\/steps\/0\/blocks\/0\/type must be equal to one of the allowed values/);
    }

    // Querverweise und SKU-Kollision: alles in einer Meldung.
    const bad2 = structuredClone(good);
    bad2.products.push({ slug: 'cup-l-grey', name: 'Sonderedition', priceCents: 3000 });      // kollidiert mit Variante
    bad2.page.steps[1]!.blocks!.push({ type: 'options', option: 'handle' });
    bad2.page.steps[2]!.blocks = [{ type: 'products', items: ['bowl'] }, { type: 'buy', jump: 7 }];
    bad2.products[0]!.options![1]!.values[1]!.tokens = { shadow: '#000' };
    try { validateConfig(bad2); assert.fail('hätte werfen müssen'); } catch (e) {
        const lines = (e as Error).message.split('\n').slice(1).map((l) => l.trim());
        assert.deepEqual(lines, [
            'cup.glaze.grey: Token "shadow" gibt es nicht in theme.tokens',
            'SKU doppelt: cup-l-grey',
            'page.steps[1]: Option "handle" fehlt am Produkt',
            'page.steps[2]: Produkt "bowl" gibt es nicht',
            'page.steps[2]: jump 7 gibt es nicht',
        ]);
    }

    // Schema-Enum und TS-Konstante laufen nicht auseinander (gehört in die Test-Suite).
    assert.deepEqual(schema.properties.page.properties.steps.items.properties.blocks.items.properties.type.enum, [...BLOCK_TYPES]);
    console.log('ok: Schema-Fehler gesammelt, Querverweise und SKU-Kollision gefunden, Enum synchron');
}
