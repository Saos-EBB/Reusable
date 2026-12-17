/*
 * Öffnungszeiten als RRULE auf der Wanduhr: echte Zeitpunkte und Slots, auch an Tagen der Zeitumstellung korrekt
 *
 * Wozu:      Öffnungs- oder Dienstzeiten („Mo–Fr 09:00, 4 Stunden“) als kurzen RRULE-Text speichern und daraus
 *            echte Zeitpunkte (UTC) und buchbare Slots machen. 09:00 soll über die Zeitumstellung 09:00 Ortszeit
 *            bleiben, und 01:00–05:00 am Umstellungstag ist 3 bzw. 5 echte Stunden lang, nicht immer 4.
 * Ablauf:    1. Strenges Format, genau drei Zeilen, sonst Fehler:
 *                 DTSTART;TZID=Europe/Vienna:20270301T090000
 *                 RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR
 *                 DURATION:PT4H
 *               Die Zeitzone wird mit Intl geprüft (unbekannt → Fehler), DURATION muss positiv sein.
 *            2. rrule rechnet auf „schwebenden“ UTC-Feldern: DTSTART geht OHNE Zeitzone als …Z hinein, die Felder
 *               der Ergebnisse SIND die Wanduhr. So kennt rrule keine Umstellung und 09:00 bleibt 09:00.
 *            3. wandZuInstant() macht aus Wanduhr + Zeitzone einen echten Zeitpunkt, nur mit Intl.DateTimeFormat
 *               (keine Zeitzonen-Bibliothek): Versatz schätzen, am Ergebnis nachmessen, einmal korrigieren.
 *               Beginn und Ende (Beginn + Dauer, beides auf der Wanduhr) werden getrennt umgerechnet.
 *            4. Abfragefenster für rrule.between() um Dauer + 36 h erweitern (Wanduhr und UTC liegen bis ~1 Tag
 *               auseinander, eine Öffnung kann vor dem Fenster beginnen), danach exakt auf [von, bis) filtern.
 *            5. Slots: ab Beginn jeder Öffnung in festen Schritten, nur ganz im Fenster und ganz in der Öffnung;
 *               mehrere sich überlappende Regeln ergeben keine doppelten Slots (Map nach Beginn).
 * Herkunft:  Saos' eigener Code: myWebLib module/termine/src/oeffnung.ts (parseOeffnung, versatz, wandZuInstant,
 *            oeffnungen, slotsAus), Tests module/termine/src/termine.test.ts. Bibliothek rrule 2.8.1
 *            (jkbrzt/rrule, BSD-3-Clause). Hier: Intl-Formatierer je Zeitzone zwischengespeichert, Selbsttest neu.
 * Braucht:   npm i rrule@2.8.1, Node 22.18+ (führt .ts direkt als ES-Modul aus). Im Projekt mit Bundler/tsc
 *            (wie myWebLib) reicht `import { RRule } from 'rrule'`; die Default-Import-Zeile unten ist nur für
 *            Node-ESM nötig (tsx ohne "type": "module" übersetzt nach CommonJS und scheitert daran).
 * Starten:   node oeffnungszeiten-rrule-wanduhr-slots.ts   (Selbsttest mit asserts, Europe/Vienna 2027)
 * Geprüft:   ja, am 2026-12-17 mit node oeffnungszeiten-rrule-wanduhr-slots.ts (Node 26.15, rrule 2.8.1) und
 *            tsc --noEmit --strict --module nodenext (tsc 5.9.3, "type": "module"). Nur Europe/Vienna und die
 *            Umstellungstage 2027 geprüft, keine Südhalbkugel, keine Zonen mit 30-Minuten-Umstellung.
 *
 * Siehe auch: backend/bots-integrationen/termine-in-kundenkalender-caldav (gebuchten Slot als Termin in den
 *            Kalender des Kunden schreiben, dort in UTC), frontend/build-auslieferung/jsonld-localbusiness-und-kontaktbox
 *            (Öffnungszeiten für Suchmaschinen als openingHoursSpecification).
 *
 * Nicht gebaut: Buchung, Feiertage/Ausnahmen (EXDATE), mehrere RRULEs in einem Text (stattdessen eine Liste von
 *            Öffnungen an slotsAus geben).
 *
 * Fallstricke:
 *   - Doppelte Stunde (Oktober, 02:00–03:00 gibt es zweimal): eine Wanduhrzeit darin gilt als die SPÄTERE
 *     (Winterzeit). 01:00–05:00 am letzten Oktobersonntag ist deshalb 5 echte Stunden lang.
 *   - Fehlende Stunde (März, 02:00–03:00 gibt es nicht): eine Zeit darin landet eine Stunde verschoben
 *     (02:30 → 01:30 Winterzeit). Öffnungen nicht in diese Stunde legen; der Selbsttest zeigt das Verhalten.
 *   - UNTIL in der RRULE ist ebenfalls Wanduhr mit Z (schwebend), keine echte UTC-Zeit.
 *   - Nie rrule mit tzid arbeiten lassen und zusätzlich selbst umrechnen: dann wird doppelt verschoben.
 *   - new Intl.DateTimeFormat() ist teuer; bei vielen Slots je Zeitzone einmal anlegen (hier: Map).
 */
// rrule 2.8.1 ist CommonJS ohne erkennbare Named Exports: in Node-ESM über den Default-Export holen.
import rrule from 'rrule';
const { RRule } = rrule;
type RRule = InstanceType<typeof RRule>;

export interface Oeffnung {
  readonly tz: string;
  readonly regel: RRule;
  /** Dauer auf der Wanduhr in ms. */
  readonly dauerMs: number;
}

export interface Intervall { readonly von: Date; readonly bis: Date }

const DTSTART = /^DTSTART;TZID=([A-Za-z0-9_+\-/]+):(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/;
const DAUER = /^DURATION:P(?:(\d{1,3})D)?(?:T(?:(\d{1,3})H)?(?:(\d{1,4})M)?)?$/;

const formatierer = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = formatierer.get(tz);
  if (!f) {
    // hourCycle h23: sonst liefert en-US um Mitternacht „24“ statt „0“.
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatierer.set(tz, f);
  }
  return f;
}

export function zeitzoneGueltig(tz: string): boolean {
  try { fmt(tz); return true; } catch { return false; }
}

export function parseOeffnung(text: string): Oeffnung {
  const zeilen = text.split(/\r?\n/).map((z) => z.trim()).filter(Boolean);
  const start = zeilen.map((z) => DTSTART.exec(z)).find(Boolean);
  const regelZeile = zeilen.find((z) => z.startsWith('RRULE:'));
  const dauer = zeilen.map((z) => DAUER.exec(z)).find(Boolean);
  if (!start) throw new Error('DTSTART;TZID=<Zone>:JJJJMMTTThhmmss fehlt oder ist kaputt');
  if (!regelZeile) throw new Error('RRULE fehlt');
  if (!dauer) throw new Error('DURATION (z. B. PT4H) fehlt oder ist kaputt');
  // Nichts Unbekanntes durchlassen (z. B. eine zweite RRULE oder EXDATE, die still ignoriert würde).
  if (zeilen.length !== 3) throw new Error('erlaubt sind genau DTSTART, RRULE und DURATION');
  const tz = start[1]!;
  if (!zeitzoneGueltig(tz)) throw new Error(`unbekannte Zeitzone ${tz}`);
  const dauerMs = ((Number(dauer[1] ?? 0) * 24 + Number(dauer[2] ?? 0)) * 60 + Number(dauer[3] ?? 0)) * 60_000;
  if (dauerMs <= 0) throw new Error('DURATION muss positiv sein');
  // Schwebend: die Wanduhr-Felder als UTC (…Z) an rrule geben, ohne TZID.
  const wand = `${start[2]}${start[3]}${start[4]}T${start[5]}${start[6]}${start[7]}Z`;
  const regel = RRule.fromString(`DTSTART:${wand}\n${regelZeile}`);
  return { tz, regel, dauerMs };
}

/** Unterschied Wanduhr − UTC in ms zum Zeitpunkt t (z. B. +1 h in Wien im Winter). */
function versatz(t: number, tz: string): number {
  const teile = fmt(tz).formatToParts(new Date(t));
  const n = (typ: string) => Number(teile.find((p) => p.type === typ)!.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(t / 1000) * 1000;
}

/** Wanduhr (als UTC-Felder) → echter Zeitpunkt. Ein Wert in der doppelten Stunde gilt als der spätere (Winterzeit). */
export function wandZuInstant(wand: Date, tz: string): Date {
  const w = wand.getTime();
  // Versatz an der Stelle schätzen, an der der Zeitpunkt ungefähr liegt, dann am Ergebnis nachmessen.
  const v1 = versatz(w - versatz(w, tz), tz);
  let t = w - v1;
  const v2 = versatz(t, tz);
  if (v2 !== v1) t = w - v2;
  return new Date(t);
}

/** Öffnungsintervalle, die [von, bis) berühren (auch solche, die vor `von` beginnen). */
export function oeffnungen(o: Oeffnung, von: Date, bis: Date): Intervall[] {
  const rand = 36 * 3600_000; // Wanduhr und UTC liegen höchstens ~1 Tag auseinander
  const a = new Date(von.getTime() - o.dauerMs - rand);
  const b = new Date(bis.getTime() + rand);
  const out: Intervall[] = [];
  for (const w of o.regel.between(a, b, true)) {
    const i = { von: wandZuInstant(w, o.tz), bis: wandZuInstant(new Date(w.getTime() + o.dauerMs), o.tz) };
    if (i.bis > von && i.von < bis) out.push(i);
  }
  return out;
}

/** Slots in Schritten von `slotMinuten` ab Beginn jeder Öffnung; nur solche, die ganz in [von, bis] liegen. */
export function slotsAus(liste: readonly Oeffnung[], slotMinuten: number, von: Date, bis: Date): Intervall[] {
  if (!(slotMinuten > 0)) throw new RangeError('slotMinuten muss positiv sein');
  const schritt = slotMinuten * 60_000;
  const nachBeginn = new Map<number, Intervall>();
  for (const o of liste) {
    for (const i of oeffnungen(o, von, bis)) {
      for (let s = i.von.getTime(); s + schritt <= i.bis.getTime(); s += schritt) {
        if (s >= von.getTime() && s + schritt <= bis.getTime()) nachBeginn.set(s, { von: new Date(s), bis: new Date(s + schritt) });
      }
    }
  }
  return [...nachBeginn.values()].sort((x, y) => x.von.getTime() - y.von.getTime());
}

// ---------------------------------------------------------------------------------------------------------------
// Selbsttest. Zeitumstellung Europe/Vienna 2027 nach EU-Regel (letzter Sonntag): 28.03. 02:00 → 03:00 (MEZ → MESZ),
// 31.10. 03:00 → 02:00 (MESZ → MEZ).
import assert from 'node:assert/strict';
import { argv } from 'node:process';
import { fileURLToPath } from 'node:url';

function selbsttest(): void {
  const H = 3600_000;
  const iso = (d: Date) => d.toISOString();
  const tag = (s: string) => [new Date(`${s}T00:00:00Z`), new Date(new Date(`${s}T00:00:00Z`).getTime() + 24 * H)] as const;

  // 1. Nacht 01:00–05:00: am letzten Märzsonntag 3 echte Stunden, am letzten Oktobersonntag 5, sonst 4.
  const nacht = parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T010000\nRRULE:FREQ=DAILY;COUNT=300\nDURATION:PT4H');
  // Nach Ortsdatum suchen: 01:00 Wien am 31.10. ist noch Sommerzeit, also 30.10. 23:00Z.
  const ortsdatum = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
  const amOrtstag = (o: Oeffnung, s: string) => {
    const [von, bis] = tag(s);
    return oeffnungen(o, new Date(von.getTime() - 24 * H), new Date(bis.getTime() + 24 * H)).find((x) => ortsdatum.format(x.von) === s)!;
  };
  const dauerAm = (s: string) => {
    const i = amOrtstag(nacht, s);
    return (i.bis.getTime() - i.von.getTime()) / H;
  };
  assert.equal(dauerAm('2027-03-28'), 3);
  assert.equal(dauerAm('2027-10-31'), 5);
  assert.equal(dauerAm('2027-03-27'), 4);
  assert.equal(dauerAm('2027-11-01'), 4);
  const maerz = amOrtstag(nacht, '2027-03-28');
  assert.equal(iso(maerz.von), '2027-03-28T00:00:00.000Z'); // 01:00 MEZ
  assert.equal(iso(maerz.bis), '2027-03-28T03:00:00.000Z'); // 05:00 MESZ

  // 2. 09:00 bleibt über die Umstellung 09:00 Ortszeit: davor 08:00Z (MEZ), danach 07:00Z (MESZ), im Herbst zurück.
  const dienst = parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY;COUNT=300\nDURATION:PT4H');
  const beginn = (s: string) => iso(oeffnungen(dienst, ...tag(s))[0]!.von);
  assert.equal(beginn('2027-03-27'), '2027-03-27T08:00:00.000Z');
  assert.equal(beginn('2027-03-29'), '2027-03-29T07:00:00.000Z');
  assert.equal(beginn('2027-11-01'), '2027-11-01T08:00:00.000Z');
  const ortszeit = new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' });
  for (const s of ['2027-03-27', '2027-03-28', '2027-03-29', '2027-10-30', '2027-10-31', '2027-11-01']) {
    assert.equal(ortszeit.format(oeffnungen(dienst, ...tag(s))[0]!.von), '09:00', s);
  }

  // 3. 30-Minuten-Slots: 4 h → 8 Slots; Fenster schneidet ab; überlappende Regeln ergeben keine Doppelten.
  const slots = slotsAus([dienst], 30, ...tag('2027-03-29'));
  assert.equal(slots.length, 8);
  assert.equal(iso(slots[0]!.von), '2027-03-29T07:00:00.000Z');
  assert.equal(iso(slots[7]!.bis), '2027-03-29T11:00:00.000Z');
  const halb = slotsAus([dienst], 30, new Date('2027-03-29T08:15:00Z'), new Date('2027-03-29T09:40:00Z'));
  assert.deepEqual(halb.map((x) => iso(x.von)), ['2027-03-29T08:30:00.000Z', '2027-03-29T09:00:00.000Z']);
  const mittag = parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T110000\nRRULE:FREQ=DAILY;COUNT=300\nDURATION:PT4H');
  const beide = slotsAus([dienst, mittag], 30, ...tag('2027-03-29')); // 09–13 und 11–15 → 09–15
  assert.equal(beide.length, 12);
  assert.equal(new Set(beide.map((x) => x.von.getTime())).size, 12);
  // Nachtöffnung im Oktober: 5 echte Stunden → 10 Slots zu 30 min (23:00Z bis 04:00Z).
  const okt = amOrtstag(nacht, '2027-10-31');
  assert.equal(iso(okt.von), '2027-10-30T23:00:00.000Z'); // 01:00 MESZ
  assert.equal(slotsAus([nacht], 30, okt.von, okt.bis).length, 10);

  // 4. Wochenregel: nur Mo–Fr.
  const werktags = parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR\nDURATION:PT8H');
  assert.equal(oeffnungen(werktags, new Date('2027-03-22T00:00:00Z'), new Date('2027-03-29T00:00:00Z')).length, 5);

  // 5. Fehlende Stunde (Fallstrick): 02:30 am 28.03. gibt es nicht, landet bei 01:30 MEZ.
  assert.equal(iso(wandZuInstant(new Date('2027-03-28T02:30:00Z'), 'Europe/Vienna')), '2027-03-28T00:30:00.000Z');
  // Doppelte Stunde: 02:30 am 31.10. gilt als die spätere (MEZ, 01:30Z).
  assert.equal(iso(wandZuInstant(new Date('2027-10-31T02:30:00Z'), 'Europe/Vienna')), '2027-10-31T01:30:00.000Z');

  // 6. Ungültiges wirft.
  assert.throws(() => parseOeffnung('DTSTART;TZID=Europe/Wien:20270301T090000\nRRULE:FREQ=DAILY\nDURATION:PT4H'), /unbekannte Zeitzone/);
  assert.throws(() => parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY'), /DURATION/);
  assert.throws(() => parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY\nDURATION:PT0H'), /positiv/);
  assert.throws(() => parseOeffnung('DTSTART:20270301T090000Z\nRRULE:FREQ=DAILY\nDURATION:PT4H'), /DTSTART/);
  assert.throws(() => parseOeffnung('DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY\nDURATION:PT4H\nEXDATE:20270302T090000'), /genau/);

  console.log('ok: Umstellungstage 3 h / 5 h, 09:00 bleibt Ortszeit, Slots ohne Doppelte, Fehler werfen');
}

if (argv[1] === fileURLToPath(import.meta.url)) selbsttest();
