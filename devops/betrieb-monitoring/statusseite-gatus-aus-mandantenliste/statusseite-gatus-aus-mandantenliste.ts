/*
 * Gatus-Konfiguration aus der Mandantenliste erzeugen: ein Monitor pro Kundenseite, nichts von Hand pflegen
 *
 * Wozu:      Bei vielen Mandanten vergisst man beim Hand-Pflegen eines Dashboards (Uptime Kuma) schnell eine
 *            Seite. Gatus liest alle Monitore aus einer YAML-Datei. Diese Datei wird hier aus derselben Liste
 *            erzeugt, aus der auch Deploy und CI ihre Mandanten nehmen: neuer Kunde = automatisch überwacht.
 * Ablauf:    1. mandanten.json: [{ slug, domain, titel }] (im Projekt aus clients/<slug>/ zusammengesucht).
 *            2. Pro Mandant ein Endpoint: Status 200, Seitentitel im HTML (nicht nur „irgendwas antwortet“),
 *               Antwortzeit, Zertifikat noch mindestens 10 Tage gültig.
 *            3. Alarm über ntfy (siehe alarm-aufs-handy-ntfy): erst nach 3 Fehlschlägen, Entwarnung bei Erfolg.
 *               Token kommt als ${NTFY_TOKEN} aus der Umgebung, nicht in die Datei.
 *            4. Datei schreiben, Gatus lädt Änderungen der Konfiguration selbst neu.
 * Herkunft:  Gatus (TwiN/gatus, Apache-2.0), README: endpoints/conditions ([STATUS], [BODY] == pat(*…*),
 *            [RESPONSE_TIME], [CERTIFICATE_EXPIRATION]), alerting.ntfy mit default-alert, storage sqlite,
 *            Umgebungsvariablen ${VAR} und `$$` als Escape. Eigene Datei.
 * Braucht:   Node 22, keine Pakete (YAML wird als einfacher Text erzeugt)
 * Starten:   npx tsx statusseite-gatus-aus-mandantenliste.ts mandanten.json > config/config.yaml
 *            ohne Argument: Selbsttest mit Beispieldaten
 * Geprüft:   ja, am 2026-12-07 mit npx tsx (Node 22.23): Ausgabe mit PyYAML 6 geparst und Felder geprüft,
 *            tsc --noEmit --strict. Gatus selbst nicht gestartet (Image in der Prüfumgebung nicht ladbar),
 *            die .yml nur mit `docker compose config -q`.
 *
 * Fallstricke:
 *   - `$` im Seitentitel muss als `$$` stehen, sonst ersetzt Gatus es als Umgebungsvariable.
 *   - `*` im Titel ist in pat() ein Platzhalter: wird hier entfernt.
 *   - `titel` so eintragen, wie er im HTML steht: aus " wird dort oft &quot;, aus & wird &amp;.
 *   - Gatus auf einem ANDEREN Server als die Kundenseiten betreiben, sonst fällt der Wächter mit aus.
 *   - Prüft nur, was von außen sichtbar ist. Ob Mails rausgehen oder Backups laufen, sagt das nicht:
 *     dafür Push-Monitore (Backup meldet sich) oder Smoke-Tests nach dem Deploy.
 */
import { readFileSync } from 'node:fs';

export interface Mandant { slug: string; domain: string; titel: string; gruppe?: string }

const q = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

export function gatusConfig(mandanten: Mandant[], ntfy = { url: 'https://ntfy.example.com', topic: 'alarme' }): string {
  const zeilen = [
    '# Erzeugt von statusseite-gatus-aus-mandantenliste.ts. Nicht von Hand ändern.',
    'storage:',
    '  type: sqlite',
    '  path: /data/gatus.db',
    'alerting:',
    '  ntfy:',
    `    url: ${q(ntfy.url)}`,
    `    topic: ${q(ntfy.topic)}`,
    '    token: "${NTFY_TOKEN}"',
    '    priority: 4',
    '    default-alert:',
    '      failure-threshold: 3',
    '      success-threshold: 2',
    '      send-on-resolved: true',
    'endpoints:',
  ];
  const gesehen = new Set<string>();
  for (const m of mandanten) {
    if (!/^[a-z0-9-]+$/.test(m.slug)) throw new Error(`Slug ungültig: ${m.slug}`);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(m.domain)) throw new Error(`Domain ungültig: ${m.domain}`);
    if (gesehen.has(m.slug)) throw new Error(`Slug doppelt: ${m.slug}`);
    gesehen.add(m.slug);
    const titel = m.titel.replace(/\*/g, '').replace(/\$/g, '$$$$').trim();
    zeilen.push(
      `  - name: ${q(m.slug)}`,
      `    group: ${q(m.gruppe ?? 'kunden')}`,
      `    url: ${q(`https://${m.domain}/`)}`,
      '    interval: 2m',
      '    conditions:',
      '      - "[STATUS] == 200"',
      `      - ${q(`[BODY] == pat(*<title>*${titel}*)`)}`,
      '      - "[RESPONSE_TIME] < 3000"',
      '      - "[CERTIFICATE_EXPIRATION] > 240h"',
      '    alerts:',
      '      - type: ntfy',
    );
  }
  return zeilen.join('\n') + '\n';
}

// ---- Aufruf / Selbsttest ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const datei = process.argv[2];
  if (datei) {
    process.stdout.write(gatusConfig(JSON.parse(readFileSync(datei, 'utf8'))));
  } else {
    const yaml = gatusConfig([
      { slug: 'pizzeria', domain: 'pizzeria-beispiel.at', titel: 'Pizzeria "Da Gino"' },
      { slug: 'halde', domain: 'halde.example.com', titel: 'Halde – 5$ Rabatt*' , gruppe: 'shop' },
    ]);
    console.log(yaml);
    for (const [boese, grund] of [
      [{ slug: 'A B', domain: 'x.at', titel: 't' }, 'Slug'],
      [{ slug: 'x', domain: 'x.at/../evil', titel: 't' }, 'Domain'],
    ] as const) {
      try { gatusConfig([boese]); throw new Error('nicht erkannt: ' + grund); }
      catch (e) { if ((e as Error).message.startsWith('nicht erkannt')) throw e; }
    }
    console.log('# ok');
  }
}
