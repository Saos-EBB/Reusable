/*
 * Mailadresse per DNS prüfen (MX, Null-MX, A/AAAA-Fallback), dreiwertiges Ergebnis
 *
 * Wozu:      Vor dem Versand an eine automatisch gefundene Adresse will man wissen, ob die Domain überhaupt
 *            Mail annimmt, ohne eine Mail zu schicken. Das Ergebnis hat drei Werte, damit ein wackliges
 *            Netz keine guten Adressen als kaputt markiert.
 * Ablauf:    1. Rohtext bereinigen (mailto:, %40, ?subject=..., Punkt am Ende, Großschreibung).
 *            2. Syntax prüfen, Domain herausziehen. Syntax falsch -> 'dead'.
 *            3. MX abfragen. Genau ein MX mit leerem Ziel = Null-MX (RFC 7505) -> 'dead'. Sonst MX da -> 'ok'.
 *            4. Kein MX: A, dann AAAA abfragen (RFC 5321: ohne MX ist der Host selbst der Mailserver).
 *            5. Fehler unterscheiden: ENOTFOUND/ENODATA = "gibt es nicht"; alles andere (Timeout,
 *               SERVFAIL, kein Netz) = "konnte nicht fragen" -> 'unknown'.
 * Herkunft:  eigenes Projekt (privat): lib/mail-check.ts (pruefeDomain, cleanAddress), test/mail-check.test.ts
 * Braucht:   nichts (node:dns/promises). Geprüft mit Node 22.
 * Starten:   node dns-mx-pruefung.ts            (Demo mit nachgebautem DNS, kein Netz nötig)
 * Geprüft:   ja, am 2026-11-15 mit `node dns-mx-pruefung.ts` und `tsc --noEmit --strict`;
 *            der echte Resolver (defaultDns) wurde nicht gegen das Netz geprüft
 *
 * Bewusst KEIN SMTP-Probe (verbinden, RCPT TO, abbrechen): viele Server blocken das oder werten es als
 * Spam, und die eigene Absender-IP kann dadurch auf Sperrlisten landen. Geprüft wird also nur die Domain,
 * nicht das Postfach. 'ok' heißt "Domain nimmt Mail an", nicht "Adresse existiert".
 */
import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { domainToASCII } from 'node:url';

export type DomainVerdict = 'ok' | 'dead' | 'unknown';

const ADDRESS_RE = /^[a-zA-Z0-9._%+-]+@([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,})$/;

/** Adressen aus Webseiten kommen roh: "mailto:Jobs%40Firma.example?subject=Hallo" ist normal. */
export function cleanAddress(raw: string): string {
    let s = raw.trim().replace(/^mailto:/i, '').split('?')[0];
    try { s = decodeURIComponent(s); } catch { /* kaputte %-Folge: roh weiter, die Syntaxprüfung fängt es */ }
    return s.replace(/\.+$/, '').toLowerCase(); // Punkt am Satzende wird oft mitkopiert
}

/** Nur das, was gebraucht wird. So lässt sich im Test ein Objekt mit drei Funktionen einsetzen. */
export interface DnsLookup {
    resolveMx(domain: string): Promise<{ exchange: string; priority: number }[]>;
    resolve4(domain: string): Promise<string[]>;
    resolve6(domain: string): Promise<string[]>;
}

// ENOTFOUND = Domain gibt es nicht (NXDOMAIN). ENODATA = Domain gibt es, aber keinen Eintrag dieses Typs.
// Alles andere (ETIMEOUT, ESERVFAIL, ECONNREFUSED, ...) sagt nichts über die Domain aus.
const NOT_THERE = new Set(['ENOTFOUND', 'ENODATA']);
const codeOf = (err: unknown) => (err as { code?: string })?.code ?? '';

function defaultDns(): DnsLookup {
    // Eigener Resolver statt der globalen dns-Funktionen: Timeout und Versuche sind sonst nicht einstellbar,
    // und ein hängender DNS-Server hielte den ganzen Lauf auf.
    return new Resolver({ timeout: 5000, tries: 2 });
}

export async function checkDomain(email: string, dns: DnsLookup = defaultDns()): Promise<DomainVerdict> {
    // Umlaut-Domains (info@büro.de) vor der Syntaxprüfung in Punycode wandeln (xn--bro-hoa.de), sonst
    // fielen sie durch ADDRESS_RE und gälten zu Unrecht als 'dead'. Ungültige Domain: domainToASCII gibt ''.
    const at = email.lastIndexOf('@');
    const ascii = at > 0 ? domainToASCII(email.slice(at + 1)) : '';
    const domain = ascii ? ADDRESS_RE.exec(email.slice(0, at + 1) + ascii)?.[1] : undefined;
    if (!domain) return 'dead';
    try {
        const mx = await dns.resolveMx(domain);
        // Null-MX: genau EIN Eintrag mit leerem Ziel bedeutet "diese Domain empfängt ausdrücklich keine Mail".
        // Je nach Resolver kommt das Ziel als '' oder '.' an.
        if (mx.length === 1 && (mx[0].exchange === '' || mx[0].exchange === '.')) return 'dead';
        if (mx.length > 0) return 'ok';
    } catch (err) {
        if (!NOT_THERE.has(codeOf(err))) return 'unknown';
        if (codeOf(err) === 'ENOTFOUND') return 'dead'; // Domain existiert gar nicht: A/AAAA kann man sich sparen
        // ENODATA: kein MX, aber die Domain gibt es -> weiter zum Fallback
    }
    for (const lookup of [dns.resolve4.bind(dns), dns.resolve6.bind(dns)]) {
        try {
            if ((await lookup(domain)).length > 0) return 'ok';
        } catch (err) {
            if (!NOT_THERE.has(codeOf(err))) return 'unknown';
        }
    }
    return 'dead';
}

// ---------------------------------------------------------------------------------------------
// Demo mit nachgebautem DNS
// ---------------------------------------------------------------------------------------------
const dnsError = (code: string) => Object.assign(new Error(code), { code });

function fakeDns(zone: Record<string, { mx?: string[] | string; a?: string[] | string; aaaa?: string[] | string }>): DnsLookup {
    // Wert ist entweder die Liste der Einträge oder ein Fehlercode; fehlender Eintrag = ENODATA, fehlende Domain = ENOTFOUND
    const answer = <T>(domain: string, type: 'mx' | 'a' | 'aaaa', map: (v: string) => T): Promise<T[]> => {
        const entry = zone[domain];
        if (!entry) return Promise.reject(dnsError('ENOTFOUND'));
        const value = entry[type];
        if (value === undefined) return Promise.reject(dnsError('ENODATA'));
        if (typeof value === 'string') return Promise.reject(dnsError(value));
        return Promise.resolve(value.map(map));
    };
    return {
        resolveMx: (d) => answer(d, 'mx', (exchange) => ({ exchange, priority: 10 })),
        resolve4: (d) => answer(d, 'a', (ip) => ip),
        resolve6: (d) => answer(d, 'aaaa', (ip) => ip),
    };
}

async function demo() {
    assert.equal(cleanAddress(' mailto:Jobs%40Firm.example?subject=Hi '), 'jobs@firm.example');
    assert.equal(cleanAddress('info@firm.example.'), 'info@firm.example');

    const dns = fakeDns({
        'with-mx.example': { mx: ['mail.with-mx.example'] },
        'null-mx.example': { mx: [''], a: ['192.0.2.1'] },   // Null-MX schlägt den A-Eintrag
        'only-a.example': { a: ['192.0.2.2'] },
        'only-aaaa.example': { aaaa: ['2001:db8::1'] },
        'empty.example': {},                                  // Domain da, aber weder MX noch A/AAAA
        'xn--bro-hoa.de': { mx: 'ETIMEOUT' },                // büro.de in Punycode: Netzfehler = unknown
        'timeout.example': { mx: 'ETIMEOUT' },
        'servfail-on-a.example': { a: 'ESERVFAIL' },
    });
    const cases: [string, DomainVerdict][] = [
        ['jobs@with-mx.example', 'ok'],
        ['jobs@null-mx.example', 'dead'],
        ['jobs@only-a.example', 'ok'],
        ['jobs@only-aaaa.example', 'ok'],
        ['jobs@empty.example', 'dead'],
        ['jobs@missing.example', 'dead'],
        ['info@büro.de', 'unknown'],               // Umlaut-Domain wird gewandelt und nachgeschlagen (vorher 'dead')
        ['jobs@timeout.example', 'unknown'],       // nicht 'dead': das Netz war schuld, nicht die Domain
        ['jobs@servfail-on-a.example', 'unknown'],
        ['no-at-sign.example', 'dead'],
        ['jobs@localhost', 'dead'],                // keine TLD
    ];
    for (const [email, expected] of cases) {
        assert.equal(await checkDomain(email, dns), expected, email);
    }
    console.log(`ok: ${cases.length} Fälle (ok / dead / unknown)`);
}

demo().catch((err) => { console.error(err); process.exit(1); });
