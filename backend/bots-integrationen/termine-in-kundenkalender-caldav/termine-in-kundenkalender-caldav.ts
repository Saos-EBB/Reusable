/*
 * Termine in den Kalender des Kunden schreiben und lesen (CalDAV mit tsdav, iCal selbst gebaut)
 *
 * Wozu:      Der Kunde soll Termine aus der App (Abholung, Beratung, Erinnerung) in SEINEM Kalender sehen:
 *            Nextcloud, Apple iCloud, Google, Fastmail. Die gemeinsame Sprache ist CalDAV (RFC 4791);
 *            ein Termin ist eine kleine iCalendar-Datei (RFC 5545) unter einer URL im Kalender.
 * Ablauf:    1. Kalender-URL und App-Passwort des Kunden in seiner Modul-Config (verschlüsselt speichern).
 *            2. Termin → iCal-Text mit eigener UID (= Termin-ID@Domain, damit Updates dieselbe Datei treffen).
 *            3. createCalendarObject() legt die Datei <uid>.ics an (PUT mit If-None-Match: *, also nie
 *               überschreiben). Ändern: updateCalendarObject() mit der ETag aus dem Lesen.
 *            4. Lesen: fetchCalendarObjects() mit Zeitraum, z. B. für „wer ist nächste Woche verfügbar“.
 * Herkunft:  tsdav (natelindev/tsdav, MIT) 2.5.2, Typen aus dist/calendar.d.ts (createCalendarObject,
 *            fetchCalendarObjects mit timeRange) und getBasicAuthHeaders. iCal-Regeln aus RFC 5545
 *            (CRLF, Escapes, Zeilen falten nach 75 Oktetten, DTSTAMP in UTC). Eigene Datei.
 * Braucht:   npm i tsdav@2, Node 22
 * Starten:   npx tsx termine-in-kundenkalender-caldav.ts (Selbsttest gegen einen lokalen CalDAV-Fake)
 * Geprüft:   ja, am 2026-12-07 mit npx tsx (tsdav 2.5.2, Node 22.23) gegen einen HTTP-Fake, der PUT und
 *            REPORT beantwortet, und tsc --noEmit --strict. NICHT gegen einen echten CalDAV-Server
 *            (Nextcloud/iCloud/Google): deren Eigenheiten sind ungeprüft.
 *
 * Fallstricke:
 *   - Google verlangt OAuth statt App-Passwort (tsdav: authMethod 'Oauth'); iCloud und Nextcloud gehen mit
 *     App-Passwort und Basic Auth. Nie das Hauptpasswort des Kunden speichern.
 *   - Zeiten: hier immer UTC (…Z). Wer lokale Zeit mit TZID schreibt, muss einen VTIMEZONE-Block
 *     mitliefern, sonst zeigen manche Clients falsche Uhrzeiten.
 *   - Text in SUMMARY/DESCRIPTION escapen (\ ; , und Zeilenumbrüche), sonst bricht die Datei oder ein
 *     Kundeneingabe-Text fügt eigene Felder ein.
 *   - Kalenderdaten sind Personendaten (Name im Titel, Ort): im Modul-Manifest unter `daten` angeben.
 */
import { createCalendarObject, fetchCalendarObjects, getBasicAuthHeaders, type DAVCalendar } from 'tsdav';

export interface Termin { id: string; titel: string; beschreibung?: string; ort?: string; start: Date; ende: Date }

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20261207T090000Z

/** Zeile nach 75 Oktetten falten (Folgezeile beginnt mit Leerzeichen), ohne UTF-8-Zeichen zu zerschneiden. */
export function falte(zeile: string): string {
  const teile: string[] = [];
  let aktuell = '';
  let bytes = 0;
  for (const z of zeile) {
    const b = Buffer.byteLength(z);
    const grenze = teile.length === 0 ? 75 : 74; // Folgezeilen: 1 Byte für das Leerzeichen
    if (bytes + b > grenze) { teile.push(aktuell); aktuell = ''; bytes = 0; }
    aktuell += z;
    bytes += b;
  }
  teile.push(aktuell);
  return teile.join('\r\n ');
}

export function terminAlsIcal(t: Termin, domain: string, jetzt = new Date()): string {
  if (!(t.ende > t.start)) throw new Error('Ende muss nach Start liegen');
  if (!/^[a-zA-Z0-9-]+$/.test(t.id)) throw new Error('Termin-ID ungültig');
  const zeilen = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//mylib//kalender//DE',
    'BEGIN:VEVENT',
    `UID:${t.id}@${domain}`,
    `DTSTAMP:${utc(jetzt)}`,
    `DTSTART:${utc(t.start)}`,
    `DTEND:${utc(t.ende)}`,
    `SUMMARY:${esc(t.titel)}`,
    ...(t.beschreibung ? [`DESCRIPTION:${esc(t.beschreibung)}`] : []),
    ...(t.ort ? [`LOCATION:${esc(t.ort)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return zeilen.map(falte).join('\r\n') + '\r\n';
}

export interface Kalender { url: string; benutzer: string; appPasswort: string }

const auth = (k: Kalender) => getBasicAuthHeaders({ username: k.benutzer, password: k.appPasswort });

export async function trageEin(k: Kalender, t: Termin, domain: string) {
  const calendar: DAVCalendar = { url: k.url };
  const res = await createCalendarObject({
    calendar,
    filename: `${t.id}.ics`,
    iCalString: terminAlsIcal(t, domain),
    headers: auth(k),
  });
  if (!res.ok) throw new Error(`Kalender antwortet ${res.status}`); // 412 = gibt es schon → update statt create
}

export async function termineIm(k: Kalender, von: Date, bis: Date) {
  return fetchCalendarObjects({
    calendar: { url: k.url },
    timeRange: { start: von.toISOString(), end: bis.toISOString() },
    headers: auth(k),
  });
}

// ---- Selbsttest gegen einen CalDAV-Fake ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const { createServer } = await import('node:http');
  const gespeichert = new Map<string, string>();
  const anfragen: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      anfragen.push(`${req.method} ${req.url} ${req.headers['if-none-match'] ?? ''}`);
      if (req.headers.authorization !== 'Basic ' + Buffer.from('kunde:app-pw').toString('base64')) return void res.writeHead(401).end();
      if (req.method === 'PUT') {
        if (gespeichert.has(req.url!) && req.headers['if-none-match'] === '*') return void res.writeHead(412).end();
        gespeichert.set(req.url!, body);
        return void res.writeHead(201, { etag: '"1"' }).end();
      }
      if (req.method === 'REPORT') {
        const antworten = [...gespeichert].map(([href, ics]) =>
          `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>"1"</d:getetag>` +
          `<c:calendar-data>${ics.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</c:calendar-data></d:prop>` +
          `<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join('');
        return void res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
          .end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${antworten}</d:multistatus>`);
      }
      res.writeHead(405).end();
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const k: Kalender = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/cal/kunde/`, benutzer: 'kunde', appPasswort: 'app-pw' };

  const t: Termin = {
    id: 'termin-42',
    titel: 'Abholung; Torte, „Schwarzwälder“',
    beschreibung: 'Zeile 1\nZeile 2 ' + 'sehr lang '.repeat(12),
    start: new Date('2026-12-18T09:00:00Z'),
    ende: new Date('2026-12-18T09:30:00Z'),
  };
  const ics = terminAlsIcal(t, 'baeckerei.at', new Date('2026-12-07T10:00:00Z'));
  console.log(ics);
  if (!ics.includes('SUMMARY:Abholung\\; Torte\\, „Schwarzwälder“') || !ics.includes('DTSTART:20261218T090000Z')) throw new Error('iCal falsch');
  for (const z of ics.split('\r\n')) if (Buffer.byteLength(z) > 75) throw new Error('Zeile zu lang: ' + z);
  const entfaltet = ics.replace(/\r\n /g, ''); // so liest ein Client die gefalteten Zeilen
  if (!entfaltet.includes('DESCRIPTION:Zeile 1\\nZeile 2 ' + 'sehr lang '.repeat(12) + '\r\n')) throw new Error('Falten verliert Text');

  await trageEin(k, t, 'baeckerei.at');
  let doppelt = false;
  try { await trageEin(k, t, 'baeckerei.at'); } catch (e) { doppelt = (e as Error).message.includes('412'); }
  const liste = await termineIm(k, new Date('2026-12-01'), new Date('2027-01-01'));
  server.close();

  console.log(anfragen);
  console.log(liste.map(o => o.url));
  if (!doppelt) throw new Error('Überschreiben nicht verhindert');
  if (liste.length !== 1 || !String(liste[0].data).includes('UID:termin-42@baeckerei.at')) throw new Error('Lesen falsch');
  console.log('ok');
}
