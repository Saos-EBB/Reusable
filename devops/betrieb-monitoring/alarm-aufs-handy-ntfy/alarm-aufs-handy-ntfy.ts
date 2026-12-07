/*
 * Alarm aufs Handy über ntfy, ohne Kundendaten in der Nachricht
 *
 * Wozu:      Wenn bei einem Mandanten etwas bricht (Update zurückgerollt, Backup fehlt, Missbrauchsverdacht),
 *            soll der Betreiber es sofort am Handy sehen. ntfy ist ein Push-Dienst über einfaches HTTP:
 *            POST an https://<server>/<topic>, die App am Handy hat das Topic abonniert.
 * Ablauf:    1. ntfy selbst hosten (alarm-aufs-handy-ntfy.yml), Zugriff standardmäßig gesperrt.
 *            2. Ein Benutzer pro Absender mit Schreibrecht nur auf das Alarm-Topic, dazu ein Token.
 *            3. melde() kennt nur feste Ereignis-Arten. Die Nachricht enthält Mandant, Art und Zeit,
 *               NIE Inhalte (keine Mail-Texte, Namen, Eingaben). Details stehen im Log beim Mandanten.
 *            4. Ein Fehler beim Melden darf die App nicht stoppen: Timeout, Fehler nur loggen.
 * Herkunft:  ntfy (binwiederhier/ntfy, Apache-2.0 oder GPLv2, hier Apache-2.0 gewählt), docs/publish.md
 *            (X-Title, X-Priority 1–5, X-Tags, Authorization: Bearer tk_…). Eigene Datei.
 * Braucht:   Node 22 (fetch, AbortSignal.timeout), ein ntfy-Server mit Token
 * Starten:   npx tsx alarm-aufs-handy-ntfy.ts (Selbsttest gegen einen lokalen Fake-Server)
 *            Echt: NTFY_URL=https://ntfy.example.com NTFY_TOPIC=alarme NTFY_TOKEN=tk_… im Mandanten-Stack
 * Geprüft:   ja, am 2026-12-07 mit npx tsx (Node 22.23) gegen einen lokalen HTTP-Fake und
 *            tsc --noEmit --strict. Nicht gegen einen echten ntfy-Server (Image in der Prüfumgebung nicht
 *            ladbar). Die .yml nur mit `docker compose config -q`.
 *
 * Fallstricke:
 *   - Topic-Namen sind auf öffentlichen Servern wie Passwörter: wer den Namen kennt, liest mit. Darum
 *     eigener Server mit deny-all, nicht ntfy.sh, wenn die Meldung irgendetwas über Kunden verrät.
 *   - Header dürfen nur ASCII enthalten: Titel deshalb aus festen Texten ohne Umlaute; der Body ist UTF-8.
 *   - Keine Kundendaten in der Meldung: sonst verarbeitet der Betreiber personenbezogene Daten des
 *     Kunden und braucht dafür einen Auftragsverarbeitungsvertrag.
 *   - Alarm-Flut begrenzen: gleiche Art + Mandant höchstens alle 10 Minuten (hier `sperreMs`).
 */

export type Art = 'update-zurueckgerollt' | 'backup-fehlt' | 'missbrauch-verdacht' | 'smoke-rot';

const TITEL: Record<Art, string> = {
  'update-zurueckgerollt': 'Update zurueckgerollt',
  'backup-fehlt': 'Backup fehlt',
  'missbrauch-verdacht': 'Missbrauchsverdacht',
  'smoke-rot': 'Smoke-Test rot',
};
const PRIO: Record<Art, 1 | 2 | 3 | 4 | 5> = {
  'update-zurueckgerollt': 4,
  'backup-fehlt': 4,
  'missbrauch-verdacht': 5,
  'smoke-rot': 4,
};

export interface NtfyZiel { url: string; topic: string; token: string }

const zuletzt = new Map<string, number>();

export async function melde(ziel: NtfyZiel, art: Art, mandant: string, sperreMs = 10 * 60_000): Promise<boolean> {
  if (!/^[a-z0-9-]{1,40}$/.test(mandant)) throw new Error('Mandant muss ein Slug sein'); // kein freier Text
  const schluessel = `${art}:${mandant}`;
  const jetzt = Date.now();
  if (jetzt - (zuletzt.get(schluessel) ?? 0) < sperreMs) return false;
  zuletzt.set(schluessel, jetzt);
  try {
    const res = await fetch(`${ziel.url.replace(/\/$/, '')}/${encodeURIComponent(ziel.topic)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ziel.token}`,
        'X-Title': `${mandant}: ${TITEL[art]}`,
        'X-Priority': String(PRIO[art]),
        'X-Tags': art === 'missbrauch-verdacht' ? 'rotating_light' : 'warning',
      },
      body: `${TITEL[art]} bei ${mandant} um ${new Date(jetzt).toISOString()}. Details im Log des Mandanten.`,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error('ntfy antwortet', res.status);
    return res.ok;
  } catch (e) {
    console.error('ntfy nicht erreichbar:', (e as Error).message); // App läuft weiter
    return false;
  }
}

// ---- Selbsttest ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const { createServer } = await import('node:http');
  const empfangen: { pfad?: string; headers: Record<string, unknown>; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      empfangen.push({ pfad: req.url, headers: req.headers, body });
      res.writeHead(req.headers.authorization === 'Bearer tk_test' ? 200 : 403).end('{}');
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const ziel = { url: `http://127.0.0.1:${port}/`, topic: 'alarme', token: 'tk_test' };

  const ok1 = await melde(ziel, 'update-zurueckgerollt', 'pizzeria');
  const ok2 = await melde(ziel, 'update-zurueckgerollt', 'pizzeria'); // gesperrt (Flut)
  const ok3 = await melde({ ...ziel, token: 'falsch' }, 'backup-fehlt', 'halde');
  let slugFehler = false;
  try { await melde(ziel, 'smoke-rot', 'Max Mustermann <max@x.at>'); } catch { slugFehler = true; }
  const ok4 = await melde({ ...ziel, url: 'http://127.0.0.1:1' }, 'smoke-rot', 'kiez'); // Server weg
  server.close();

  console.log(empfangen[0]);
  const e = empfangen[0];
  if (!ok1 || ok2 || ok3 || !slugFehler || ok4) throw new Error('Rückgaben falsch');
  if (empfangen.length !== 2 || e.pfad !== '/alarme') throw new Error('falsche Anzahl/Pfad');
  if (e.headers['x-title'] !== 'pizzeria: Update zurueckgerollt' || e.headers['x-priority'] !== '4') throw new Error('Header falsch');
  console.log('ok');
}
