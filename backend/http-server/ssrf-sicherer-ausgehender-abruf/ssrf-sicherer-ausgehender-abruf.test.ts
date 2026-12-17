// Tests ohne Netz: node --test ssrf-sicherer-ausgehender-abruf.test.ts
// Fake-Resolver statt DNS; eine „Netz-Attrappe“ (Agent mit eigenem createConnection) leitet jede Verbindung an den
// Mock-Server auf 127.0.0.1 um und merkt sich, an welche IP der gepinnte lookup sie geschickt hätte.
import assert from 'node:assert/strict';
import { Agent, createServer, get, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type LookupFunction, type NetConnectOpts } from 'node:net';
import { after, before, test } from 'node:test';
import { abrufen, istGesperrteIp, pruefeZiel, SsrfFehler, type Adresse, type Resolver } from './ssrf-sicherer-ausgehender-abruf.ts';

const OEFFENTLICH = '93.184.215.14'; // irgendeine öffentliche Adresse; verbunden wird nie dorthin, die Attrappe biegt um

let port = 0;
let treffer: string[] = [];
let antwort: (pfad: string, res: ServerResponse) => void = (_p, res) => res.end('hallo');
const server = createServer((req, res) => { treffer.push(req.url ?? ''); antwort(req.url ?? '', res); });
before(async () => { await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok)); port = (server.address() as AddressInfo).port; });
after(() => new Promise<void>((ok) => server.close(() => ok())));

/** Agent, der jede Verbindung zum Mock-Server schickt und die gepinnte Ziel-IP mitschreibt. */
function attrappe(ziele: string[]): Agent {
  const a = new Agent();
  (a as unknown as { createConnection: (o: NetConnectOpts & { host: string; lookup: LookupFunction }) => unknown }).createConnection = (o) => {
    o.lookup(o.host, { all: false }, (_e, ip) => ziele.push(String(ip)));
    return connect({ host: '127.0.0.1', port });
  };
  return a;
}
/** Resolver, der der Reihe nach die Antworten liefert und mitzählt. */
function fakeResolver(...antworten: string[][]): Resolver & { aufrufe: number } {
  const r = (async () => {
    const liste = antworten[Math.min(r.aufrufe++, antworten.length - 1)]!;
    return liste.map((address): Adresse => ({ address, family: address.includes(':') ? 6 : 4 }));
  }) as unknown as Resolver & { aufrufe: number };
  r.aufrufe = 0;
  return r;
}

test('istGesperrteIp: alle Schreibweisen von Loopback/privat, IPv4 in IPv6, öffentliche frei', () => {
  for (const ip of ['127.0.0.1', '127.1', '2130706433', '0x7f000001', '0177.0.0.1', '[::1]', '::1', '::ffff:10.0.0.1',
    '[::ffff:127.0.0.1]', '64:ff9b::a9fe:a9fe', '2002:c0a8::', 'fe80::1%eth0', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '255.255.255.255', 'fd00::1', '::', '2001:db8::1', 'localhost', 'irgendwas.test']) {
    assert.equal(istGesperrteIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', OEFFENTLICH, '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::', '2606:4700::1111', '2a00:1450::1']) {
    assert.equal(istGesperrteIp(ip), false, ip);
  }
});

test('URL-Prüfung: Schemata, Ports, Userinfo-Trick und Fragment, IP-Literale in jeder Schreibweise', async () => {
  for (const url of ['file:///etc/passwd', 'gopher://127.0.0.1:6379/_PING', 'dict://127.0.0.1:11211/stats', 'ftp://example.com/']) {
    await assert.rejects(pruefeZiel(url), /Schema .* nicht erlaubt/, url);
  }
  await assert.rejects(pruefeZiel('http://example.com:6379/'), /Port 6379 nicht erlaubt/);
  // Userinfo: der Parser sieht 127.0.0.1 als Host, „erlaubt“ ist nur der Benutzername
  assert.equal(new URL('http://erlaubt@127.0.0.1/').hostname, '127.0.0.1');
  await assert.rejects(pruefeZiel('http://erlaubt@127.0.0.1/'), /Zugangsdaten .* \(Host ist 127\.0\.0\.1\)/);
  await assert.rejects(pruefeZiel('http://127.0.0.1#@erlaubt.example/'), /127\.0\.0\.1 ist nicht öffentlich/);
  for (const host of ['127.1', '2130706433', '0x7f000001', '0177.0.0.1', '[::1]', '[::ffff:7f00:1]', '[64:ff9b::a9fe:a9fe]', '169.254.169.254']) {
    await assert.rejects(pruefeZiel(`http://${host}/latest/meta-data/`), SsrfFehler, host);
  }
});

test('DNS: eine gesperrte Adresse in der Antwort reicht; Metadaten-IP über Namen abgelehnt; keine Verbindung', async () => {
  treffer = [];
  const ziele: string[] = [];
  await assert.rejects(abrufen('http://gemischt.test/', { resolver: fakeResolver(['8.8.8.8', '10.0.0.1']), agent: attrappe(ziele) }), /10\.0\.0\.1/);
  await assert.rejects(abrufen('http://meta.test/', { resolver: fakeResolver(['169.254.169.254']), agent: attrappe(ziele) }), /169\.254\.169\.254/);
  await assert.rejects(abrufen('http://v6.test/', { resolver: fakeResolver(['::ffff:192.168.1.1']), agent: attrappe(ziele) }), /192\.168/);
  assert.deepEqual(ziele, []);
  assert.deepEqual(treffer, []);
});

test('Rebinding: Resolver liefert beim zweiten Aufruf 127.0.0.1, wird aber nur einmal gefragt (gepinnt)', async () => {
  treffer = [];
  const resolver = fakeResolver([OEFFENTLICH], ['127.0.0.1']);
  const ziele: string[] = [];
  const r = await abrufen('http://rebind.test/a', { resolver, agent: attrappe(ziele) });
  assert.equal(r.body.toString(), 'hallo');
  assert.equal(resolver.aufrufe, 1);
  assert.deepEqual(ziele, [OEFFENTLICH], 'verbunden wird mit genau der geprüften Adresse');

  // Gegenprobe naiv: prüfen, dann normal verbinden (löst ein zweites Mal auf) → landet bei 127.0.0.1
  treffer = [];
  const naivResolver = fakeResolver([OEFFENTLICH], ['127.0.0.1']);
  const [erste] = await naivResolver('rebind.test');
  assert.equal(istGesperrteIp(erste!.address), false, 'Prüfung sieht nur die öffentliche Adresse');
  const systemLookup: LookupFunction = (h, o, cb) => {
    void naivResolver(h).then(([a]) => (o.all ? (cb as unknown as (e: null, l: Adresse[]) => void)(null, [a!]) : cb(null, a!.address, a!.family)));
  };
  await new Promise<void>((ok, fehler) => {
    get({ host: 'rebind.test', port, path: '/naiv', lookup: systemLookup }, (res) => { res.resume(); res.on('end', ok); }).on('error', fehler);
  });
  assert.equal(naivResolver.aufrufe, 2);
  assert.deepEqual(treffer, ['/naiv'], 'naiv: interner Server wurde erreicht');
});

test('Weiterleitungen: Webhook-Variante wirft bei 3xx; Abruf-Variante prüft jeden Sprung neu', async () => {
  const resolver = fakeResolver([OEFFENTLICH]);
  antwort = (pfad, res) => {
    const ziel: Record<string, string> = {
      '/zu-intern': 'http://127.0.0.1/geheim', '/zu-gopher': 'gopher://127.0.0.1:6379/_PING',
      '/zu-meta': 'http://meta.test/', '/schritt1': '/schritt2', '/schritt2': '/ende', '/schleife': '/schleife',
    };
    if (ziel[pfad]) { res.writeHead(302, { location: ziel[pfad] }); res.end(); return; }
    res.end(`da: ${pfad}`);
  };
  try {
    treffer = [];
    await assert.rejects(abrufen('http://hook.test/zu-intern', { resolver, agent: attrappe([]), methode: 'POST', body: '{}' }),
      /Status 302: Weiterleitung nicht erlaubt/);
    await assert.rejects(abrufen('http://hook.test/zu-intern', { resolver, agent: attrappe([]), weiterleitungen: 5 }), /127\.0\.0\.1 ist nicht öffentlich/);
    await assert.rejects(abrufen('http://hook.test/zu-gopher', { resolver, agent: attrappe([]), weiterleitungen: 5 }), /Schema gopher: nicht erlaubt/);
    const metaResolver = async (h: string): Promise<Adresse[]> => [{ address: h === 'meta.test' ? '169.254.169.254' : OEFFENTLICH, family: 4 }];
    await assert.rejects(abrufen('http://hook.test/zu-meta', { resolver: metaResolver, agent: attrappe([]), weiterleitungen: 5 }), /169\.254\.169\.254/);
    assert.ok(!treffer.includes('/geheim'));

    const ok = await abrufen('http://hook.test/schritt1', { resolver, agent: attrappe([]), weiterleitungen: 2, methode: 'POST', body: 'x' });
    assert.equal(ok.body.toString(), 'da: /ende');
    assert.equal(ok.sprünge, 2);
    assert.equal(ok.url, 'http://hook.test/ende');
    await assert.rejects(abrufen('http://hook.test/schleife', { resolver, agent: attrappe([]), weiterleitungen: 3 }), /mehr als 3 Weiterleitungen/);
  } finally {
    antwort = (_p, res) => res.end('hallo');
  }
});

test('Limits: Größe (auch ohne Content-Length) und Zeit', async () => {
  const resolver = fakeResolver([OEFFENTLICH]);
  antwort = (pfad, res) => {
    if (pfad === '/gross') { res.writeHead(200, { 'content-length': 5000 }); res.end('x'.repeat(5000)); return; }
    if (pfad === '/chunked') { res.write('x'.repeat(3000)); res.end('x'.repeat(3000)); return; }
    if (pfad === '/haengt') { res.writeHead(200); res.write('a'); return; } // Body kommt nie zu Ende
    res.end('hallo');
  };
  try {
    await assert.rejects(abrufen('http://x.test/gross', { resolver, agent: attrappe([]), maxBytes: 1000 }), /zu groß \(5000/);
    await assert.rejects(abrufen('http://x.test/chunked', { resolver, agent: attrappe([]), maxBytes: 4000 }), /zu groß/);
    await assert.rejects(abrufen('http://x.test/haengt', { resolver, agent: attrappe([]), timeoutMs: 200 }), /abort|timeout/i);
  } finally {
    antwort = (_p, res) => res.end('hallo');
    server.closeAllConnections();
  }
});

test('erlaubePrivat (nur Tests): Sperrliste aus, Pinning, Schema- und Portprüfung bleiben', async () => {
  treffer = [];
  const resolver = fakeResolver(['127.0.0.1'], ['10.9.9.9']);
  const r = await abrufen(`http://intern.test:${port}/direkt`, { resolver, erlaubePrivat: true, ports: [port] });
  assert.equal(r.status, 200);
  assert.equal(resolver.aufrufe, 1);
  assert.deepEqual(treffer, ['/direkt']);
  await assert.rejects(abrufen(`http://127.0.0.1:${port}/`, { erlaubePrivat: true }), /Port \d+ nicht erlaubt/);
  await assert.rejects(abrufen('file:///etc/passwd', { erlaubePrivat: true }), /Schema file: nicht erlaubt/);
});

test('Hostname ohne Auflösung: leere DNS-Antwort abgelehnt', async () => {
  await assert.rejects(pruefeZiel('http://leer.test/', { resolver: async () => [] }), /löst nicht auf/);
});
