/*
 * Geschäftsangaben einmal pflegen: JSON-LD (schema.org LocalBusiness) und sichtbare Kontaktbox aus einer Quelle
 * Wozu:      Google zeigt Adresse, Telefon und Öffnungszeiten direkt im Suchergebnis, wenn die Seite sie als
 *            JSON-LD liefert. Stehen dieselben Angaben getrennt im HTML und im JSON-LD, laufen sie
 *            auseinander (neue Öffnungszeiten nur an einer Stelle geändert).
 * Ablauf:    1. Ein Objekt `business` in der Konfiguration (Adresse, Telefon, Zeiten, Typ).
 *            2. localBusinessJsonLd(): @type so genau wie möglich (Restaurant, Bakery, …), Pflicht sind
 *               name und address; url/image/logo nur mit absoluter https-Adresse.
 *            3. kontaktZeilen(): dieselben Angaben als sichtbare Zeilen, Tage zusammengefasst ("Mo–Fr, So").
 *            4. Nur auf der Startseite einbetten (keine Dubletten je Unterseite). <script type=
 *               "application/ld+json"> wird nicht ausgeführt, die CSP (script-src 'self') bleibt unberührt;
 *               `<` im JSON als \u003c, damit kein </script> den Block beendet.
 * Herkunft:  myWebLib skeletons/s2-product/web/seo.ts (localBusinessJsonLd), business.ts (contactPairs,
 *            dayRange), packages/core/src/types.ts (Business). Feldnamen nach schema.org.
 * Braucht:   Node 22, keine Pakete.
 * Starten:   node jsonld-localbusiness-und-kontaktbox.ts
 * Geprüft:   ja, am 2026-12-03 mit `node jsonld-localbusiness-und-kontaktbox.ts` (Node 22.23) und
 *            tsc --noEmit --strict. Nicht gegen Googles Rich-Results-Test geprüft (braucht eine öffentliche URL).
 */
import assert from 'node:assert/strict';

export type Wochentag = 'Mo' | 'Di' | 'Mi' | 'Do' | 'Fr' | 'Sa' | 'So';
export interface Business {
    type?: string; // schema.org-Unterart, ohne: LocalBusiness
    address: { street: string; postalCode: string; city: string; country: string };
    telephone?: string; // mit Ländervorwahl, "+43 732 123456"
    openingHours?: { days: Wochentag[]; opens: string; closes: string }[];
    geo?: { lat: number; lng: number };
}

const WOCHE: Wochentag[] = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const SCHEMA_TAG: Record<Wochentag, string> = { Mo: 'Monday', Di: 'Tuesday', Mi: 'Wednesday', Do: 'Thursday', Fr: 'Friday', Sa: 'Saturday', So: 'Sunday' };

export function localBusinessJsonLd(name: string, b: Business, base?: string): Record<string, unknown> {
    return {
        '@context': 'https://schema.org',
        '@type': b.type ?? 'LocalBusiness',
        name,
        address: { '@type': 'PostalAddress', streetAddress: b.address.street, postalCode: b.address.postalCode, addressLocality: b.address.city, addressCountry: b.address.country },
        ...(b.telephone ? { telephone: b.telephone } : {}),
        ...(b.openingHours?.length ? {
            openingHoursSpecification: b.openingHours.map((h) => ({
                '@type': 'OpeningHoursSpecification', dayOfWeek: h.days.map((d) => SCHEMA_TAG[d]), opens: `${h.opens}:00`, closes: `${h.closes}:00`,
            })),
        } : {}),
        ...(b.geo ? { geo: { '@type': 'GeoCoordinates', latitude: b.geo.lat, longitude: b.geo.lng } } : {}),
        ...(base?.startsWith('https://') ? { url: `${base}/` } : {}),
    };
}

/** ["Mo","Di","Mi","Do","Fr","So"] → "Mo–Fr, So": ab drei Tagen am Stück mit Strich. */
export function tagesSpanne(days: Wochentag[]): string {
    const idx = [...new Set(days)].map((d) => WOCHE.indexOf(d)).sort((a, b) => a - b);
    const teile: string[] = [];
    for (let i = 0; i < idx.length;) {
        let j = i;
        while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1) j++;
        const lauf = idx.slice(i, j + 1).map((n) => WOCHE[n]);
        teile.push(lauf.length >= 3 ? `${lauf[0]}–${lauf[lauf.length - 1]}` : lauf.join(', '));
        i = j + 1;
    }
    return teile.join(', ');
}

export function kontaktZeilen(b: Business): { label: string; value: string }[] {
    const a = b.address;
    return [
        { label: 'Adresse', value: `${a.street}, ${a.postalCode} ${a.city}` },
        ...(b.telephone ? [{ label: 'Telefon', value: b.telephone }] : []),
        ...(b.openingHours ?? []).map((h) => ({ label: tagesSpanne(h.days), value: `${h.opens}–${h.closes}` })),
    ];
}

export const jsonLdScript = (ld: unknown) => `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const b: Business = {
        type: 'Restaurant',
        address: { street: 'Hauptplatz 1', postalCode: '4020', city: 'Linz', country: 'AT' },
        telephone: '+43 732 123456',
        openingHours: [{ days: ['Mo', 'Di', 'Mi', 'Do', 'Fr'], opens: '11:00', closes: '22:00' }, { days: ['Sa', 'So'], opens: '12:00', closes: '20:00' }],
    };
    const ld = localBusinessJsonLd('Pizzeria </script> Test', b, 'https://pizzeria.example');
    assert.equal(ld['@type'], 'Restaurant');
    assert.deepEqual((ld.openingHoursSpecification as { dayOfWeek: string[] }[])[1].dayOfWeek, ['Saturday', 'Sunday']);
    assert.equal(ld.url, 'https://pizzeria.example/');
    assert.equal(localBusinessJsonLd('X', b, 'http://localhost:8080').url, undefined, 'url nur mit https');
    assert.equal(jsonLdScript(ld).includes('</script> Test'), false, '< im Namen beendet den Block nicht');

    assert.equal(tagesSpanne(['Mo', 'Di', 'Mi', 'Do', 'Fr', 'So']), 'Mo–Fr, So');
    assert.equal(tagesSpanne(['Sa', 'So']), 'Sa, So');
    assert.deepEqual(kontaktZeilen(b), [
        { label: 'Adresse', value: 'Hauptplatz 1, 4020 Linz' },
        { label: 'Telefon', value: '+43 732 123456' },
        { label: 'Mo–Fr', value: '11:00–22:00' },
        { label: 'Sa, So', value: '12:00–20:00' },
    ]);
    console.log(jsonLdScript(ld));
    console.log('ok: JSON-LD und Kontaktzeilen aus derselben Quelle');
}
