/*
 * Wo landet die Eingabe? Reflexions-Kontext eines Canary bestimmen und rohe Zeichen auswerten
 *
 * Wozu:      Regressionstest für eigene Formulare und Templates gegen XSS. Statt Angriffs-Payloads
 *            schickt der Test einen harmlosen, eindeutigen Canary mit den Testzeichen <>"'`\/&; und
 *            schaut nach, WO er in der Antwort landet (HTML-Text, Attribut, Skript, Kommentar, …) und
 *            WELCHE Zeichen unkodiert zurückkommen. Eine feste Tabelle Kontext × rohe Zeichen sagt dann
 *            „ausbrechbar ja/nein“. Ein vergessenes Escaping in einem Template wird so rot, ohne dass
 *            ein Browser oder ein alert() nötig ist.
 * Ablauf:    1. `neuerMarker()` erzeugt pro Parameter UND pro Request einen eigenen Marker (rk + 10 Hex);
 *               `canary(marker)` baut daraus `<marker>a<Z>Z"Z'Z…;Z<marker>z`. Das Z hinter jedem
 *               Testzeichen trennt die Zeichen, damit z. B. `\` + `/` nicht wie die JS-Escape `\/` aussieht.
 *            2. Request mit genau EINEM präparierten Parameter (die anderen bleiben harmlos), damit jede
 *               Fundstelle eindeutig einem Parameter zugeordnet ist.
 *            3. `classifyReflection(body, marker)`: jede Fundstelle des Start-Markers suchen, Kontext an
 *               dieser Stelle mit einem kleinen HTML-/JS-Zustandsautomaten bestimmen (body, attr_dq,
 *               attr_sq, attr_unq, js_string, js_template, js_code, url_attr, comment, textarea_title).
 *            4. Das Stück zwischen Start- und End-Marker zerlegen: Entities (&lt;), %XX und im JS
 *               Backslash-Escapes (\" \x3c <) zählen als kodiert, alles andere als roh.
 *            5. `ausbrechbar(kontext, rohe)`: Nachschlagen in der festen Tabelle `ENTSCHEIDUNG`.
 *            6. Stored: `pruefeGespeichert()` schreibt den Canary per POST und liest danach die
 *               angegebenen Folgeseiten (Liste, Detail) mit derselben Analyse.
 *            Event-Handler (onclick="…"): der Browser dekodiert Entities VOR dem JS, &#39; zählt dort also
 *            als rohes '. Content-Type ohne text/html wird klassifiziert, aber nicht gemeldet.
 * Herkunft:  Saos' eigenes Repo artex-knowledge (github.com/Saos-EBB/artex-knowledge, Stand 9387047):
 *            docs/classes/reflected-xss.md (Abschnitte „Erkennung“, „Probe-Idee“ Schritte 2–6 und
 *            „ARTEXLight-Bezug“ mit dem Vorschlag classify_reflection + Entscheidungstabelle) und
 *            knowledge/reflected-xss.json; Code hier neu geschrieben. Hintergrund nur verlinkt, eigene Worte:
 *            OWASP XSS Prevention Cheat Sheet (CC BY-SA 4.0)
 *            https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html
 *            und PortSwigger „Cross-site scripting contexts“ https://portswigger.net/web-security/cross-site-scripting/contexts
 *            Die Testzeichen <>"'`\/&; sind Allgemeingut. Kein Code aus ARTEX/ARTEXLight.
 * Braucht:   Node ab 22.18 (führt .ts direkt aus; geprüft mit Node 26.15), keine Pakete.
 * Starten:   node --test --test-reporter spec reflexion-kontext-canary.test.ts
 * Geprüft:   ja, am 2026-12-17 mit dem Befehl oben (Node 26.15.0): 23 feste HTML-Antworten pro Kontext
 *            (roh, korrekt kodiert, halb kodiert; textarea, title und Kommentar als inerte Fälle) gegen
 *            die erwartete Tabelle, alle Tabellenzeilen einzeln, dazu ein lokaler node:http-Server:
 *            von ungeschütztem und geschütztem Echo wird genau eines gemeldet, ebenso beim
 *            Gästebuch (Stored), JSON-Echo nicht gemeldet, ein Marker pro Parameter und Request,
 *            fremder Host wird abgelehnt, auch bei Umleitung (redirect: manual, jeder Hop gegen erlaubteHosts); tsc --noEmit --strict (TypeScript 7.0.2) grün; 35 Tests grün.
 *
 * Siehe auch: frontend/bausteine-widgets/nutzer-html-bereinigen-dompurify (wenn Nutzer-HTML gewollt ist:
 *            bereinigen statt kodieren), frontend/build-auslieferung/csp-und-sicherheits-header (CSP als
 *            zweite Schicht, falls doch ein Ausbruch durchrutscht).
 *
 * Nicht gebaut: kein Headless-Browser, keine DOM-XSS-Erkennung (location.hash → innerHTML sieht ein
 *            HTTP-Test nicht), kein Ausbruchs-Beweis mit echten Payloads, keine Proben gegen fremde Ziele
 *            (Standard: nur 127.0.0.1/localhost/::1, eigene Staging-Hosts per `erlaubteHosts`).
 *
 * Fallstricke:
 * - attr_unq, js_template, js_code und url_attr sind IMMER ausbrechbar: Leerzeichen, `${` und
 *   `javascript:` brauchen keines der Testzeichen. Dort hilft nur, die Eingabe gar nicht erst so
 *   einzubauen (Attribut quotieren, Daten nur als JSON in einen String, Schema-Allowlist für URLs).
 * - textarea, title und HTML-Kommentar sind „inert“: rohe Anführungszeichen schaden dort nicht, erst
 *   `</` (bzw. `>` für `-->`). Ohne diese Ausnahme meldet ein Test jeden Kommentar-Echo falsch.
 *   style wird wie textarea behandelt (Ausbruch nur über `</style`).
 * - Escaping mit Backslash ohne den Backslash selbst zu escapen (`"` → `\"`) ist kaputt: ein eigenes
 *   `\` macht aus `\"` wieder `\\"`. Darum steht `\` in der js_string-Zeile als eigener Weg.
 * - JSON.stringify kodiert weder `'` noch `</script>`: in einem '…'-String oder ohne `<`-Escape bleibt es
 *   ausbrechbar (siehe Test).
 * - In Event-Handlern helfen HTML-Entities nicht gegen JS-Ausbruch, der Browser dekodiert sie vorher.
 * - Ein früherer roher Ausbruch verschiebt den Zustand für spätere Fundstellen derselben Antwort; die
 *   erste ausbrechbare Fundstelle ist die maßgebliche.
 * - Nur Start-Tag-Kontexte und Strings werden verfolgt; JS-Regex-Literale und JS-Kommentare werden
 *   nicht unterschieden (Marker in einem JS-Kommentar zählt vorsichtshalber als js_code).
 * - CSP mildert, ersetzt das Kodieren aber nicht; sie steht nur als Hinweis im Bericht.
 */

import { randomBytes } from 'node:crypto';

export type Kontext =
  | 'body'
  | 'attr_dq'
  | 'attr_sq'
  | 'attr_unq'
  | 'js_string'
  | 'js_template'
  | 'js_code'
  | 'url_attr'
  | 'comment'
  | 'textarea_title';

export const TESTZEICHEN = ['<', '>', '"', "'", '`', '\\', '/', '&', ';'] as const;
const TRENNER = 'Z';

/** Eindeutiger Marker aus Buchstaben und Ziffern (übersteht jedes Escaping). Pro Parameter und Request neu. */
export function neuerMarker(): string {
  return 'rk' + randomBytes(5).toString('hex');
}

export function canary(marker: string): string {
  return `${marker}a` + TESTZEICHEN.map((z) => z + TRENNER).join('') + `${marker}z`;
}

// ------------------------------------------------------------------ Entscheidungstabelle

type Weg = { zeichen: string[]; text: string; nurImScript?: true };
type Zeile = { immer?: string; wege: Weg[] };

/** Fest: Kontext × roh zurückgekommene Zeichen → ausbrechbar. 'ANF' = Anführungszeichen des JS-Strings. */
export const ENTSCHEIDUNG: Record<Kontext, Zeile> = {
  body: { wege: [{ zeichen: ['<'], text: '< öffnet ein eigenes Tag' }] },
  attr_dq: { wege: [{ zeichen: ['"'], text: '" beendet den Attributwert' }] },
  attr_sq: { wege: [{ zeichen: ["'"], text: "' beendet den Attributwert" }] },
  attr_unq: { immer: 'Wert ohne Anführungszeichen: Leerzeichen startet ein neues Attribut', wege: [] },
  js_string: {
    wege: [
      { zeichen: ['ANF'], text: 'Anführungszeichen beendet den String' },
      { zeichen: ['\\'], text: 'eigener Backslash hebt das Escaping des Servers auf' },
      { zeichen: ['<', '/'], text: '</script> beendet den Skriptblock', nurImScript: true },
    ],
  },
  js_template: { immer: 'Template-Literal: ${…} braucht keines der Testzeichen', wege: [] },
  js_code: { immer: 'Eingabe steht an einer Code-Stelle', wege: [] },
  url_attr: { immer: 'Eingabe bestimmt den Anfang der URL (javascript:)', wege: [] },
  comment: { wege: [{ zeichen: ['>'], text: '--> beendet den Kommentar' }] },
  textarea_title: { wege: [{ zeichen: ['<', '/'], text: '</textarea>, </title> bzw. </style> beendet den Block' }] },
};

export function ausbrechbar(
  kontext: Kontext,
  rohe: Iterable<string>,
  opt: { anfuehrung?: string | null; imScript?: boolean } = {},
): { ja: boolean; weg: string | null } {
  const zeile = ENTSCHEIDUNG[kontext];
  if (zeile.immer) return { ja: true, weg: zeile.immer };
  const roh = new Set(rohe);
  for (const w of zeile.wege) {
    if (w.nurImScript && !opt.imScript) continue;
    const noetig = w.zeichen.map((z) => (z === 'ANF' ? (opt.anfuehrung ?? '"') : z));
    if (noetig.every((z) => roh.has(z))) return { ja: true, weg: w.text };
  }
  return { ja: false, weg: null };
}

// ------------------------------------------------------------------ Kontext bestimmen

type Lage = {
  kontext: Kontext;
  anfuehrung: string | null; // JS-String: ' oder "; Attribut: " ' oder ''
  tag: string | null;
  attribut: string | null;
  imScript: boolean;
  handler: { attributAnfuehrung: string } | null;
};

const URL_ATTRIBUTE = new Set(['href', 'src', 'action', 'formaction', 'poster', 'data', 'cite', 'xlink:href']);
const INERT = new Set(['textarea', 'title', 'style']);

function jsLage(js: string): { kontext: 'js_string' | 'js_template' | 'js_code'; anfuehrung: string | null } {
  let z: 'code' | 'sq' | 'dq' | 'tpl' | 'zeile' | 'block' = 'code';
  const offeneTemplates: number[] = []; // Klammertiefe vor jedem ${
  let tiefe = 0;
  for (let i = 0; i < js.length; i++) {
    const c = js[i];
    if (z === 'code') {
      if (c === "'") z = 'sq';
      else if (c === '"') z = 'dq';
      else if (c === '`') z = 'tpl';
      else if (c === '/' && js[i + 1] === '/') (z = 'zeile'), i++;
      else if (c === '/' && js[i + 1] === '*') (z = 'block'), i++;
      else if (c === '{') tiefe++;
      else if (c === '}') {
        if (tiefe === 0 && offeneTemplates.length) (tiefe = offeneTemplates.pop()!), (z = 'tpl');
        else tiefe = Math.max(0, tiefe - 1);
      }
    } else if (z === 'sq' || z === 'dq') {
      if (c === '\\') i++;
      else if (c === (z === 'sq' ? "'" : '"') || c === '\n') z = 'code';
    } else if (z === 'tpl') {
      if (c === '\\') i++;
      else if (c === '`') z = 'code';
      else if (c === '$' && js[i + 1] === '{') offeneTemplates.push(tiefe), (tiefe = 0), (z = 'code'), i++;
    } else if (z === 'zeile') {
      if (c === '\n') z = 'code';
    } else if (c === '*' && js[i + 1] === '/') (z = 'code'), i++;
  }
  if (z === 'sq') return { kontext: 'js_string', anfuehrung: "'" };
  if (z === 'dq') return { kontext: 'js_string', anfuehrung: '"' };
  if (z === 'tpl') return { kontext: 'js_template', anfuehrung: '`' };
  return { kontext: 'js_code', anfuehrung: null };
}

const BENANNT: Record<string, string> = {
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", sol: '/', bsol: '\\', grave: '`', semi: ';', num: '#', equals: '=',
};
const ENTITAET = new RegExp(`^&(?:#[0-9]+;?|#[xX][0-9a-fA-F]+;?|(?:${Object.keys(BENANNT).join('|')});)`);

function entitaetenDekodieren(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; ) {
    const m = s[i] === '&' ? ENTITAET.exec(s.slice(i, i + 12)) : null;
    if (!m) {
      out += s[i++];
      continue;
    }
    const e = m[0].replace(/^&|;$/g, '');
    out += e.startsWith('#x') || e.startsWith('#X')
      ? String.fromCodePoint(parseInt(e.slice(2), 16))
      : e.startsWith('#') ? String.fromCodePoint(parseInt(e.slice(1), 10)) : BENANNT[e];
    i += m[0].length;
  }
  return out;
}

function lageAn(html: string, p: number): Lage {
  type Z = 'data' | 'tag' | 'attrName' | 'nachAttrName' | 'vorWert' | 'dq' | 'sq' | 'unq' | 'kommentar' | 'inert' | 'script' | 'bis>';
  let z: Z = 'data';
  let tag = '';
  let attr = '';
  let wertStart = 0;
  let blockStart = 0;
  const tagZu = (i: number): Z => {
    blockStart = i + 1;
    return tag === 'script' ? 'script' : INERT.has(tag) ? 'inert' : 'data';
  };
  for (let i = 0; i < p; ) {
    const c = html[i];
    switch (z) {
      case 'data': {
        if (c !== '<') break;
        if (html.startsWith('<!--', i)) {
          z = 'kommentar';
          i += 4;
          continue;
        }
        const m = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(html.slice(i, i + 64));
        if (m) {
          tag = m[2].toLowerCase();
          z = m[1] ? 'bis>' : 'tag';
          i += m[0].length;
          continue;
        }
        if (html[i + 1] === '!' || html[i + 1] === '?') z = 'bis>';
        break;
      }
      case 'tag':
        if (c === '>') z = tagZu(i);
        else if (!/[\s/]/.test(c)) (z = 'attrName'), (attr = c.toLowerCase());
        break;
      case 'attrName':
        if (/\s/.test(c)) z = 'nachAttrName';
        else if (c === '=') z = 'vorWert';
        else if (c === '>') z = tagZu(i);
        else if (c === '/') z = 'tag';
        else attr += c.toLowerCase();
        break;
      case 'nachAttrName':
        if (c === '=') z = 'vorWert';
        else if (c === '>') z = tagZu(i);
        else if (!/\s/.test(c)) (z = 'attrName'), (attr = c.toLowerCase());
        break;
      case 'vorWert':
        if (c === '"') (z = 'dq'), (wertStart = i + 1);
        else if (c === "'") (z = 'sq'), (wertStart = i + 1);
        else if (c === '>') z = tagZu(i);
        else if (!/\s/.test(c)) {
          z = 'unq';
          wertStart = i;
          continue; // Zeichen gehört schon zum Wert
        }
        break;
      case 'dq':
        if (c === '"') z = 'tag';
        break;
      case 'sq':
        if (c === "'") z = 'tag';
        break;
      case 'unq':
        if (/\s/.test(c)) z = 'tag';
        else if (c === '>') z = tagZu(i);
        break;
      case 'kommentar':
        if (html.startsWith('-->', i)) {
          z = 'data';
          i += 3;
          continue;
        }
        break;
      case 'inert':
      case 'script':
        if (html.slice(i, i + tag.length + 2).toLowerCase() === `</${tag}`) z = 'bis>';
        break;
      case 'bis>':
        if (c === '>') z = 'data';
        break;
    }
    i++;
  }

  const basis = { tag: tag || null, attribut: null, imScript: false, handler: null, anfuehrung: null };
  switch (z) {
    case 'data':
      return { ...basis, tag: null, kontext: 'body' };
    case 'kommentar':
    case 'bis>':
      return { ...basis, kontext: 'comment' };
    case 'inert':
      return { ...basis, kontext: 'textarea_title' };
    case 'script':
      return { ...basis, ...jsLage(html.slice(blockStart, p)), imScript: true };
    case 'tag':
    case 'attrName':
    case 'nachAttrName':
    case 'vorWert':
      // Eingabe steht als Attributname im Tag: eigenes Attribut (z. B. onmouseover=) ist möglich.
      return { ...basis, kontext: 'attr_unq', anfuehrung: '' };
    default: {
      const anf = z === 'dq' ? '"' : z === 'sq' ? "'" : '';
      const vorher = html.slice(wertStart, p);
      if (attr.startsWith('on')) {
        return {
          ...basis,
          attribut: attr,
          ...jsLage(entitaetenDekodieren(vorher)),
          handler: { attributAnfuehrung: anf },
        };
      }
      if (URL_ATTRIBUTE.has(attr) && vorher.trim() === '') return { ...basis, attribut: attr, kontext: 'url_attr', anfuehrung: anf };
      return { ...basis, attribut: attr, kontext: z === 'dq' ? 'attr_dq' : z === 'sq' ? 'attr_sq' : 'attr_unq', anfuehrung: anf };
    }
  }
}

// ------------------------------------------------------------------ rohe Zeichen

const JS_ESCAPE = /^\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\}|[\\'"`/])/;

/** Zeichen aus TESTZEICHEN, die im Stück als sie selbst stehen (nicht als Entity, %XX oder JS-Escape). */
export function roheZeichen(stueck: string, modus: 'html' | 'js'): string[] {
  const roh = new Set<string>();
  for (let i = 0; i < stueck.length; ) {
    const rest = stueck.slice(i, i + 12);
    const m = ENTITAET.exec(rest) ?? /^%[0-9a-fA-F]{2}/.exec(rest) ?? (modus === 'js' ? JS_ESCAPE.exec(rest) : null);
    if (m) {
      i += m[0].length;
      continue;
    }
    if ((TESTZEICHEN as readonly string[]).includes(stueck[i])) roh.add(stueck[i]);
    i++;
  }
  return TESTZEICHEN.filter((z) => roh.has(z));
}

// ------------------------------------------------------------------ Kern

export type Fundstelle = {
  index: number;
  kontext: Kontext;
  anfuehrung: string | null;
  tag: string | null;
  attribut: string | null;
  imScript: boolean;
  handler: boolean;
  rohe: string[];
  vollstaendig: boolean; // End-Marker gefunden
  ausbrechbar: boolean;
  weg: string | null;
  auszug: string;
};

export function classifyReflection(body: string, marker: string): Fundstelle[] {
  const start = `${marker}a`;
  const ende = `${marker}z`;
  const funde: Fundstelle[] = [];
  for (let idx = body.indexOf(start); idx !== -1; idx = body.indexOf(start, idx + start.length)) {
    const von = idx + start.length;
    const naechster = body.indexOf(start, von);
    let bis = body.indexOf(ende, von);
    const vollstaendig = bis !== -1 && (naechster === -1 || bis < naechster) && bis - von <= 300;
    if (!vollstaendig) bis = Math.min(naechster === -1 ? body.length : naechster, von + 120);
    const stueck = body.slice(von, bis);
    const lage = lageAn(body, idx);

    let rohe: string[];
    let weg: { ja: boolean; weg: string | null };
    if (lage.handler) {
      // Browser dekodiert Entities im Attribut, danach liest der JS-Parser.
      rohe = roheZeichen(entitaetenDekodieren(stueck), 'js');
      weg = ausbrechbar(lage.kontext, rohe, { anfuehrung: lage.anfuehrung });
      const anf = lage.handler.attributAnfuehrung;
      if (!weg.ja && (anf === '' || roheZeichen(stueck, 'html').includes(anf))) {
        weg = { ja: true, weg: anf ? `${anf} beendet das Handler-Attribut` : 'Handler-Attribut ohne Anführungszeichen' };
      }
    } else {
      rohe = roheZeichen(stueck, lage.imScript ? 'js' : 'html');
      weg = ausbrechbar(lage.kontext, rohe, lage);
    }
    funde.push({
      index: idx,
      kontext: lage.kontext,
      anfuehrung: lage.anfuehrung,
      tag: lage.tag,
      attribut: lage.attribut,
      imScript: lage.imScript,
      handler: lage.handler !== null,
      rohe,
      vollstaendig,
      ausbrechbar: weg.ja,
      weg: weg.weg,
      auszug: body.slice(Math.max(0, idx - 80), Math.min(body.length, bis + ende.length + 80)),
    });
  }
  return funde;
}

// ------------------------------------------------------------------ Probe gegen eigene Endpunkte

export type Bericht = {
  parameter: string;
  marker: string;
  url: string;
  status: number;
  contentType: string;
  html: boolean;
  csp: string | null; // nur Hinweis, kein Freispruch
  fundstellen: Fundstelle[];
  gemeldet: boolean;
};

const LOKAL = ['127.0.0.1', 'localhost', '[::1]'];

function eigenesZiel(url: string, erlaubteHosts: string[] = LOKAL): URL {
  const u = new URL(url);
  if (!erlaubteHosts.includes(u.hostname)) {
    throw new Error(`Ziel ${u.hostname} ist nicht freigegeben (erlaubteHosts). Nur eigene Anwendungen prüfen.`);
  }
  return u;
}

const MAX_UMLEITUNGEN = 5;

/** fetch ohne automatisches Folgen: jede Umleitung wird gegen erlaubteHosts geprüft, bevor sie angefragt wird. */
async function holen(
  start: URL,
  init: { method: string; body?: URLSearchParams; headers?: Record<string, string> },
  erlaubteHosts?: string[],
): Promise<{ res: Response; url: string }> {
  let url = start;
  let { method, body } = init;
  for (let i = 0; i <= MAX_UMLEITUNGEN; i++) {
    const res = await fetch(url, { method, body, headers: init.headers, redirect: 'manual' });
    const ort = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !ort) return { res, url: url.href };
    await res.arrayBuffer();
    url = eigenesZiel(new URL(ort, url).href, erlaubteHosts); // fremder Host: Abbruch vor dem Request
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
    }
  }
  throw new Error(`Mehr als ${MAX_UMLEITUNGEN} Umleitungen`);
}

async function senden(
  url: URL,
  methode: 'GET' | 'POST',
  felder: Record<string, string>,
  erlaubteHosts?: string[],
): Promise<{ res: Response; url: string }> {
  const daten = new URLSearchParams(felder);
  if (methode === 'GET') {
    const u = new URL(url);
    for (const [k, v] of daten) u.searchParams.set(k, v);
    return holen(u, { method: 'GET' }, erlaubteHosts);
  }
  return holen(url, { method: 'POST', body: daten }, erlaubteHosts);
}

async function auswerten(res: Response, resUrl: string, parameter: string, marker: string): Promise<Bericht> {
  const body = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  const html = /text\/html|application\/xhtml\+xml/i.test(contentType);
  const fundstellen = classifyReflection(body, marker);
  return {
    parameter,
    marker,
    url: resUrl,
    status: res.status,
    contentType,
    html,
    csp: res.headers.get('content-security-policy'),
    fundstellen,
    gemeldet: html && fundstellen.some((f) => f.ausbrechbar),
  };
}

/** Reflected: ein Request pro Parameter, jeder mit eigenem Marker; die übrigen Felder aus `basis`. */
export async function pruefeReflektiert(ziel: {
  url: string;
  methode?: 'GET' | 'POST';
  parameter: string[];
  basis?: Record<string, string>;
  erlaubteHosts?: string[];
}): Promise<Bericht[]> {
  const url = eigenesZiel(ziel.url, ziel.erlaubteHosts);
  const berichte: Bericht[] = [];
  for (const p of ziel.parameter) {
    const marker = neuerMarker();
    const { res, url: endUrl } = await senden(url, ziel.methode ?? 'GET', { ...ziel.basis, [p]: canary(marker) }, ziel.erlaubteHosts);
    berichte.push(await auswerten(res, endUrl, p, marker));
  }
  return berichte;
}

/** Stored: Canary schreiben, danach jede Folgeseite lesen (auch mit anderem Konto, über `leseHeader`). */
export async function pruefeGespeichert(ziel: {
  schreiben: { url: string; methode?: 'GET' | 'POST'; parameter: string; basis?: Record<string, string> };
  lesen: string[];
  leseHeader?: Record<string, string>;
  erlaubteHosts?: string[];
}): Promise<Bericht[]> {
  const url = eigenesZiel(ziel.schreiben.url, ziel.erlaubteHosts);
  const leseUrls = ziel.lesen.map((u) => eigenesZiel(u, ziel.erlaubteHosts));
  const marker = neuerMarker();
  const { res } = await senden(url, ziel.schreiben.methode ?? 'POST', { ...ziel.schreiben.basis, [ziel.schreiben.parameter]: canary(marker) }, ziel.erlaubteHosts);
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`Schreiben fehlgeschlagen: HTTP ${res.status}`);
  const berichte: Bericht[] = [];
  for (const u of leseUrls) {
    const r = await holen(u, { method: 'GET', headers: ziel.leseHeader }, ziel.erlaubteHosts);
    berichte.push(await auswerten(r.res, r.url, ziel.schreiben.parameter, marker));
  }
  return berichte;
}
