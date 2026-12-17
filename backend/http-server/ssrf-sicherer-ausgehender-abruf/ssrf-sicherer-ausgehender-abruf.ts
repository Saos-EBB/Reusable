/*
 * Ausgehende Requests ohne SSRF: Adressen sperren (auch IPv4-in-IPv6/NAT64), an die geprüfte IP pinnen, Redirects neu prüfen
 *
 * Wozu:      Sobald der Server eine URL abruft, die von außen kommt (Webhook-Ziel eines Kunden, Bild-URL, Link-Vorschau,
 *            Feed), kann jemand ihn auf Ziele lenken, die nur er erreicht: sich selbst (127.0.0.1, Admin-Ports ohne
 *            Login), das interne Netz (Postgres, Redis, Router) oder den Metadatendienst der Cloud (169.254.169.254,
 *            dort liegen Zugangsdaten). Ein Blick auf den Hostnamen reicht nicht: 2130706433, 0x7f000001, 127.1,
 *            [::ffff:7f00:1] und ein DNS-Name, der auf 10.0.0.1 zeigt, sind alle „localhost“ bzw. intern.
 * Ablauf:    1. URL mit dem WHATWG-Parser lesen (new URL). Nur http/https, nur erlaubte Ports, keine Zugangsdaten in
 *               der URL. Der Parser macht aus 127.1, 2130706433, 0x7f000001, 0177.0.0.1 schon 127.0.0.1 und aus
 *               `erlaubt@127.0.0.1` den Host 127.0.0.1; geprüft wird nur, was er liefert, nie der Rohtext.
 *            2. IP-Literal: sofort gegen die Sperrliste. Hostname: EINMAL auflösen (alle Adressen, A und AAAA) und
 *               ALLE prüfen; eine gesperrte Adresse in der Antwort reicht für die Ablehnung.
 *            3. Verbinden mit eigenem `lookup`-Hook, der immer genau die geprüfte Adresse zurückgibt. Es gibt keine
 *               zweite Auflösung, also kein DNS-Rebinding zwischen Prüfung und Verbindung. Host-Header, SNI und
 *               Zertifikatsprüfung laufen weiter über den Namen aus der URL.
 *            4. Weiterleitungen nie automatisch: `weiterleitungen: 0` macht jedes 3xx zum Fehler (Webhook-Variante);
 *               mit `weiterleitungen: n` wird jedes Ziel (Location) wieder ab Schritt 1 geprüft, höchstens n Sprünge
 *               (Abruf-Variante). 301/302/303 werden zu GET ohne Body, 307/308 behalten Methode und Body.
 *            5. Zeitlimit über den ganzen Abruf inklusive Body, Größenlimit beim Lesen (Content-Length allein reicht
 *               nicht, der Server kann lügen oder chunked senden).
 *            Sperrliste (node:net BlockList): IPv4 0/8, 10/8, 100.64/10 (CGNAT), 127/8, 169.254/16 (Link-local,
 *            Metadaten), 172.16/12, 192.0.0/24, 192.0.2/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24,
 *            224/4 (Multicast), 240/4 (reserviert, inkl. 255.255.255.255). IPv6 ::/96 (unspezifiziert, Loopback ::1,
 *            IPv4-compatible), 100::/64, 2001::/32 (Teredo), 2001:db8::/32, 64:ff9b:1::/48, fc00::/7 (ULA), fe80::/10,
 *            fec0::/10, ff00::/8. IPv6, die eine IPv4 trägt, wird auf diese IPv4 zurückgeführt und dort geprüft:
 *            ::ffff:0:0/96 (IPv4-mapped), 64:ff9b::/96 (NAT64), 2002::/16 (6to4).
 * Herkunft:  Saos' eigener Code: myWebLib packages/kernel/src/http/webhook.ts (istGesperrteIp, sichererLookup,
 *            sendeWebhook) und webhook.test.ts. Hier umgebaut: Auflösung einmal vor dem Verbinden mit austauschbarem
 *            Resolver (für Tests ohne Netz), Pinning auch mit erlaubePrivat, Normalisierung über den URL-Parser,
 *            Teredo und 64:ff9b:1::/48 dazu, Port-Liste, Größenlimit, Abruf-Variante mit Redirect-Prüfung je Sprung.
 *            Hintergrund und Payload-Liste (IP-Schreibweisen, Userinfo/Fragment, Schemata, Rebinding, Redirect) aus
 *            Saos' artex-knowledge docs/classes/ssrf.md und knowledge/ssrf.json. Die Idee, SSRF-Umgehungen als feste
 *            Testmatrix durchzuspielen: ARTEX (BaaRai, AGPL-3.0), nur Idee, nichts daraus übernommen.
 *            Weiterlesen (nur verlinkt, CC BY-SA 4.0): OWASP Server-Side Request Forgery Prevention Cheat Sheet,
 *            https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
 *            Verwandt: ../lokale-web-ui-loopback-absichern (die eingehende Seite: lokaler Dienst gegen fremde
 *            Anfragen), ../webhooks-signieren-und-pruefen (Signatur der Webhooks, die hierüber rausgehen),
 *            ../../scraping/fetch-mit-timeout-und-final-url (Abruf ohne SSRF-Schutz, nur für feste eigene Ziele).
 * Braucht:   Node 22.18+ (node:net, node:dns, node:http, node:https; .ts direkt lauffähig). Keine Abhängigkeit.
 *            Beide Dateien sind ES-Module. Ohne package.json im Pfad erkennt Node das selbst; liegt weiter oben eine
 *            package.json mit "type": "commonjs", bricht der Start mit „Cannot use import statement outside a
 *            module“ ab. Dann neben die Dateien eine package.json mit {"type": "module"} legen.
 * Starten:   node --test ssrf-sicherer-ausgehender-abruf.test.ts   (ohne Netz: Fake-Resolver und Mock-Server auf 127.0.0.1)
 * Geprüft:   ja, am 2026-12-17 mit `node --test ssrf-sicherer-ausgehender-abruf.test.ts` (Node 26.15.0): 8 Tests grün.
 *            Sperrliste mit 127.0.0.1, 127.1, 2130706433, 0x7f000001, 0177.0.0.1, [::1], ::ffff:10.0.0.1,
 *            64:ff9b::a9fe:a9fe, 2002:c0a8::, fe80::1%eth0, 169.254.169.254, 100.64.0.1; öffentliche bleiben frei.
 *            file://, gopher://, dict://, fremder Port, `erlaubt@127.0.0.1` und `127.0.0.1#@erlaubt.example` werden
 *            abgelehnt, bevor eine Verbindung entsteht. Fake-Resolver mit 8.8.8.8 + 10.0.0.1 und mit 169.254.169.254
 *            abgelehnt; Resolver, der beim zweiten Aufruf eine andere Adresse liefert, wird nur einmal gefragt (gepinnt),
 *            Gegenprobe: ein naives Prüfen-dann-Verbinden fragt zweimal und landet beim lokalen Server. Mock-Server auf
 *            Port 0: 302 auf 127.0.0.1 abgelehnt, 302 auf gopher:// abgelehnt, Webhook-Variante wirft bei 302,
 *            Hop-Limit, Größenlimit (mit und ohne Content-Length), Zeitlimit bei hängendem Body. Dazu `tsc --noEmit
 *            --strict --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions
 *            --types node` (TypeScript 5.9.3, @types/node 22.20) ohne Fehler. Modul-Typ: mit package.json
 *            {"type": "commonjs"} im Ordner SyntaxError (nachgestellt), mit {"type": "module"} 8 Tests grün.
 *
 * Fallstricke:
 * - fetch() (undici) hat keinen lookup-Hook pro Anfrage; deshalb node:http/https. Mit fetch bräuchte es einen eigenen
 *   undici-Agent mit connect.lookup, sonst löst fetch den Namen ein zweites Mal auf.
 * - Prüfen, dann `fetch(url)`: genau das ist DNS-Rebinding. Der Angreifer-DNS liefert mit TTL 0 erst eine öffentliche,
 *   dann eine interne Adresse. Der Test „naiv“ zeigt es.
 * - Für IP-Literale ruft Node den lookup-Hook gar nicht auf; deshalb werden sie vorher selbst geprüft.
 * - Nicht den Rohtext der URL mit Regexen prüfen. Nur `new URL(...).hostname` zählt, dieselbe Auswertung, die auch
 *   beim Verbinden gilt.
 * - Bei einem Wechsel des Ursprungs (anderer Host bei der Weiterleitung) eigene Header wie Authorization nicht
 *   mitschicken. Dieses Snippet setzt keine; wer welche ergänzt, muss sie beim Sprung entfernen.
 * - erlaubePrivat schaltet nur die Sperrliste aus (Tests, bewusst interne Ziele); Pinning, Schemata, Ports und
 *   Limits bleiben aktiv.
 * - Kein Ersatz für Egress-Firewall und IMDSv2; die Sperre im Code ist die erste Schicht, nicht die einzige.
 * - Nicht enthalten: Proxy-Unterstützung (über einen Proxy entscheidet dessen Auflösung, nicht diese) und eine
 *   Allowlist-Verwaltung. Wo nur bekannte Ziele erlaubt sind, ist eine feste Allowlist vor diesem Abruf besser.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type Agent, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export class SsrfFehler extends Error {}

const GESPERRT = new BlockList();
const V4: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const V6: Array<[string, number]> = [
  ['::', 96], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['64:ff9b:1::', 48], ['fc00::', 7], ['fe80::', 10],
  ['fec0::', 10], ['ff00::', 8],
];
for (const [netz, laenge] of V4) GESPERRT.addSubnet(netz, laenge, 'ipv4');
for (const [netz, laenge] of V6) GESPERRT.addSubnet(netz, laenge, 'ipv6');

/** IPv6 → 8 Gruppen à 16 Bit; eine IPv4 am Ende („::ffff:1.2.3.4“) zählt als zwei Gruppen. */
function gruppen(v6: string): number[] {
  const teil = (s: string): number[] => {
    if (!s) return [];
    return s.split(':').flatMap((g) => {
      if (!g.includes('.')) return [parseInt(g, 16)];
      const [a, b, c, d] = g.split('.').map(Number) as [number, number, number, number];
      return [a * 256 + b, c * 256 + d];
    });
  };
  if (!v6.includes('::')) return teil(v6);
  const [links, rechts] = v6.split('::') as [string, string];
  const l = teil(links), r = teil(rechts);
  return [...l, ...Array<number>(8 - l.length - r.length).fill(0), ...r];
}
const v4aus = (hoch: number, tief: number) => `${hoch >> 8}.${hoch & 255}.${tief >> 8}.${tief & 255}`;

/**
 * true, wenn die Adresse nicht öffentlich ist. Nimmt jede Schreibweise, die der URL-Parser als Host akzeptiert
 * (127.1, 2130706433, 0x7f000001, [::1]). Ein Hostname ist keine IP und gilt als gesperrt: erst auflösen, dann prüfen.
 */
export function istGesperrteIp(eingabe: string): boolean {
  let ip = eingabe.replace(/^\[|\]$/g, '').replace(/%.*$/, ''); // Klammern und Zone (fe80::1%eth0) weg
  if (!isIP(ip)) {
    try { ip = new URL(`http://${eingabe}/`).hostname.replace(/^\[|\]$/g, ''); } catch { return true; }
  }
  const art = isIP(ip);
  if (art === 4) return GESPERRT.check(ip, 'ipv4');
  if (art !== 6) return true;
  const g = gruppen(ip.toLowerCase());
  const nullBis = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (nullBis(5) && g[5] === 0xffff) return GESPERRT.check(v4aus(g[6]!, g[7]!), 'ipv4'); // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return GESPERRT.check(v4aus(g[6]!, g[7]!), 'ipv4'); // NAT64 64:ff9b::a.b.c.d
  }
  if (g[0] === 0x2002) return GESPERRT.check(v4aus(g[1]!, g[2]!), 'ipv4'); // 6to4 2002:AABB:CCDD::
  return GESPERRT.check(ip, 'ipv6');
}

export interface Adresse { address: string; family: number }
/** Löst einen Namen in alle Adressen auf. Standard: das System (dns.lookup, also auch /etc/hosts). */
export type Resolver = (host: string) => Promise<Adresse[]>;
const systemResolver: Resolver = (host) => dnsLookup(host, { all: true });

/** lookup-Hook für http.request, der immer genau diese eine Adresse liefert. */
export function gepinnterLookup(ziel: Adresse): LookupFunction {
  return (_host, opt, cb) => {
    if (opt.all) (cb as unknown as (e: null, a: Adresse[]) => void)(null, [ziel]);
    else cb(null, ziel.address, ziel.family);
  };
}

export interface AbrufOptionen {
  methode?: string;
  body?: string | Buffer;
  headers?: Record<string, string>;
  /** 0 = jedes 3xx ist ein Fehler (Webhook). n = höchstens n Sprünge, jeder neu geprüft. Standard 0. */
  weiterleitungen?: number;
  /** Erlaubte Ports. Standard: 80 und 443. */
  ports?: number[];
  timeoutMs?: number;
  maxBytes?: number;
  resolver?: Resolver;
  /** Eigener Agent (Keep-Alive). Er darf createConnection nicht ersetzen, sonst greift das Pinning nicht; der Test tut es bewusst. */
  agent?: Agent;
  /** Sperrliste aus. Nur für Tests oder bewusst interne Ziele; Pinning und alle anderen Prüfungen bleiben. */
  erlaubePrivat?: boolean;
}

export interface AbrufErgebnis { status: number; url: string; headers: IncomingMessage['headers']; body: Buffer; sprünge: number }

/** Prüft eine URL und liefert die Adresse, mit der verbunden wird. Wirft SsrfFehler. */
export async function pruefeZiel(roh: string, opt: AbrufOptionen = {}): Promise<{ url: URL; ziel: Adresse }> {
  let url: URL;
  try { url = new URL(roh); } catch { throw new SsrfFehler(`keine gültige URL: ${roh}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SsrfFehler(`Schema ${url.protocol} nicht erlaubt`);
  if (url.username || url.password) throw new SsrfFehler(`Zugangsdaten in der URL nicht erlaubt (Host ist ${url.hostname})`);
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!(opt.ports ?? [80, 443]).includes(port)) throw new SsrfFehler(`Port ${port} nicht erlaubt`);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const art = isIP(host);
  if (art) {
    if (!opt.erlaubePrivat && istGesperrteIp(host)) throw new SsrfFehler(`Ziel ${host} ist nicht öffentlich`);
    return { url, ziel: { address: host, family: art } };
  }
  const adressen = await (opt.resolver ?? systemResolver)(host);
  if (!adressen.length) throw new SsrfFehler(`${host} löst nicht auf`);
  const boese = opt.erlaubePrivat ? undefined : adressen.find((a) => istGesperrteIp(a.address));
  if (boese) throw new SsrfFehler(`${host} löst auf nicht-öffentliche Adresse ${boese.address} auf`);
  return { url, ziel: adressen[0]! };
}

/**
 * Ruft eine fremde URL ab: geprüft, an die geprüfte IP gepinnt, Weiterleitungen je Sprung neu geprüft.
 * Wirft SsrfFehler bei gesperrtem Ziel, sonst Error bei Netzfehler, Zeit- oder Größenlimit.
 */
export async function abrufen(start: string, opt: AbrufOptionen = {}): Promise<AbrufErgebnis> {
  const signal = AbortSignal.timeout(opt.timeoutMs ?? 10_000);
  const maxBytes = opt.maxBytes ?? 1024 * 1024;
  const maxSpruenge = opt.weiterleitungen ?? 0;
  let aktuell = start;
  let methode = (opt.methode ?? 'GET').toUpperCase();
  let body = opt.body;
  for (let sprung = 0; ; sprung++) {
    const { url, ziel } = await pruefeZiel(aktuell, opt);
    const res = await new Promise<IncomingMessage>((ok, fehler) => {
      const anfrage = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const headers: Record<string, string | number> = { ...opt.headers };
      if (body !== undefined) headers['content-length'] = Buffer.byteLength(body);
      const req = anfrage(url, { method: methode, headers, lookup: gepinnterLookup(ziel), signal, agent: opt.agent }, ok);
      req.on('error', fehler);
      req.end(body);
    });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && (maxSpruenge === 0 || res.headers.location)) {
      res.resume();
      if (maxSpruenge === 0) throw new SsrfFehler(`Status ${status}: Weiterleitung nicht erlaubt`);
      if (sprung >= maxSpruenge) throw new SsrfFehler(`mehr als ${maxSpruenge} Weiterleitungen`);
      aktuell = new URL(res.headers.location!, url).href; // oben geprüft: vorhanden. Relativ zur aktuellen URL; Prüfung oben im nächsten Durchlauf
      if (status === 303 || ((status === 301 || status === 302) && methode !== 'GET' && methode !== 'HEAD')) {
        methode = 'GET';
        body = undefined;
      }
      continue;
    }
    const laenge = Number(res.headers['content-length'] ?? 0);
    if (laenge > maxBytes) { res.destroy(); throw new Error(`Antwort zu groß (${laenge} > ${maxBytes} Byte)`); }
    const teile: Buffer[] = [];
    let gelesen = 0;
    for await (const stueck of res as AsyncIterable<Buffer>) {
      gelesen += stueck.length;
      if (gelesen > maxBytes) { res.destroy(); throw new Error(`Antwort zu groß (> ${maxBytes} Byte)`); }
      teile.push(stueck);
    }
    return { status, url: url.href, headers: res.headers, body: Buffer.concat(teile), sprünge: sprung };
  }
}
