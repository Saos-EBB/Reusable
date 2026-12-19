/*
 * `t('nav.feed')` mit JSON-Wörterbuch, und ein Test, der Fehlercodes aus der Doku gegen die Texte prüft
 *
 * Wozu:      Zwei Dinge. (a) Die kleinste brauchbare Übersetzungsfunktion: Punkt-Pfad durch ein JSON-Objekt,
 *            `{platzhalter}` füllen. (b) Das Backend kennt Fehlercodes, das Frontend die Texte dazu. Ohne
 *            Prüfung wird irgendwann ein neuer Code ausgeliefert, zu dem es keinen Text gibt, und der Nutzer
 *            sieht `errors.card_declined`. Ein Test liest die Code-Liste aus der Doku und verlangt je Code
 *            einen Text.
 * Ablauf:    1. `lookup(key)` läuft Teil für Teil durch das verschachtelte Objekt.
 *            2. `t(key, params)` ersetzt `{name}`; ein unbekannter Schlüssel kommt als Schlüssel zurück.
 *            3. Das Backend erzeugt `docs/error-codes.md` (eine Tabellenzeile pro Code) per Kommando.
 *            4. `parseErrorCodes()` zieht die Codes per Regex aus dem Rohtext.
 *            5. Der Test verlangt für jeden Code `hasText('errors.<code>')`.
 * Herkunft:  eigenes Projekt (privat): frontend/src/i18n/index.ts, frontend/src/i18n/errorCodes.ts,
 *            frontend/src/i18n/errorCodes.test.ts, frontend/src/api.ts (`errorText`)
 * Braucht:   nichts (Node 22). Im Projekt: vite + vitest, dort kommt die Doku per `?raw`-Import (siehe unten).
 * Starten:   node i18n-punkt-schluessel-und-doku-test.ts
 * Geprüft:   ja, am 2026-11-15 mit `node i18n-punkt-schluessel-und-doku-test.ts` (Node 22.23) und
 *            tsc --noEmit --strict
 */

type Dict = { [key: string]: string | Dict }
export type Params = Record<string, string | number>

// Im Projekt eine Datei `en.json`, eingebunden mit `import en from './en.json'`.
// JSON statt TS-Objekt hat einen Preis: Schlüssel sind dem Compiler nur als `string` bekannt, Tippfehler
// in `t('nav.fed')` fallen erst zur Laufzeit auf. Dafür können Nicht-Programmierer die Datei pflegen.
const en: Dict = {
  nav: { feed: 'Home', chat: 'Chat' },
  inbox: { unread: '{count} new messages for {name}' },
  errors: {
    validation_failed: 'Please check your input.',
    not_found: 'This page does not exist.',
    rate_limited: 'Too many requests. Try again in {retry_after} s.',
  },
}

function lookup(key: string, dict: Dict = en): string | undefined {
  let node: string | Dict | undefined = dict
  for (const part of key.split('.')) {
    // Pfad läuft in einen Text hinein ('nav.feed.x') oder ins Leere: beides ist „nicht gefunden“.
    if (typeof node !== 'object') return undefined
    node = node[part]
  }
  // Ein Zwischenknoten ('nav') ist kein Text.
  return typeof node === 'string' ? node : undefined
}

/**
 * Text zu einem Punkt-Schlüssel. Unbekannte Schlüssel kommen als Schlüssel zurück: Ein sichtbares
 * `nav.fed` in der Oberfläche fällt beim Testen sofort auf, ein leerer Knopf nicht.
 */
export function t(key: string, params: Params = {}): string {
  const text = lookup(key) ?? key
  // Platzhalter ohne Wert bleiben stehen ('{name}'), statt zu 'undefined' zu werden.
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match))
}

/** Für Tests: Gibt es wirklich einen Text? (`t()` selbst verrät das nicht, es liefert immer etwas.) */
export function hasText(key: string): boolean {
  return lookup(key) !== undefined
}

/** Fehlertext zu einer Antwort `{"error": "<code>", "detail": {...}}` des Backends. */
export function errorText(code: string, detail: Record<string, unknown> = {}): string {
  const retryAfter = typeof detail.retry_after === 'number' ? detail.retry_after : '…'
  return t(`errors.${code}`, { retry_after: retryAfter })
}

/**
 * Codes aus der erzeugten Markdown-Tabelle: eine Zeile pro Code, "| `code` | HTTP | Bedeutung |".
 * Die Doku ist die Schnittstelle zwischen Backend und Frontend-Test: Das Backend schreibt sie per
 * Kommando aus seiner Fehlerliste, niemand pflegt sie von Hand. Der Test hängt damit an einer Datei
 * im Repo und nicht an einem laufenden Backend.
 */
export function parseErrorCodes(markdown: string): string[] {
  // `^` mit Flag `m` = Zeilenanfang. Die Kopfzeile "| Code |" hat keine Backticks und fällt heraus.
  return [...markdown.matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((m) => m[1]!)
}

/*
 * So sieht der Test im Projekt aus (vitest). `?raw` ist eine Vite-Funktion: Der Import liefert den
 * Dateiinhalt als Zeichenkette, auch für Dateien außerhalb von `src/`. TypeScript braucht dafür
 * `/// <reference types="vite/client" />`.
 *
 *   import { describe, expect, it } from 'vitest'
 *   import markdown from '../../../docs/error-codes.md?raw'
 *
 *   describe('error codes', () => {
 *     const codes = parseErrorCodes(markdown)
 *     it('liest die Liste aus der Doku', () => {
 *       // Untergrenze, damit ein geändertes Tabellenformat nicht still zu „0 Codes, alles gut“ führt
 *       expect(codes.length).toBeGreaterThan(50)
 *       expect(codes).toContain('validation_failed')
 *     })
 *     it('jeder Code hat einen Text', () => {
 *       // Liste der fehlenden vergleichen statt `every()`: Die Fehlermeldung nennt dann die Codes.
 *       expect(codes.filter((c) => !hasText(`errors.${c}`))).toEqual([])
 *     })
 *   })
 */

// ---------------------------------------------------------------------------------------------------
// Demo: dieselbe Prüfung ohne Testframework, mit einem Ausschnitt der Doku als Zeichenkette.
if (import.meta.main) {
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default

  assert.equal(t('nav.feed'), 'Home')
  assert.equal(t('inbox.unread', { count: 3, name: 'Ada' }), '3 new messages for Ada')
  assert.equal(t('inbox.unread', { count: 3 }), '3 new messages for {name}', 'fehlender Wert bleibt sichtbar')
  assert.equal(t('nav.fed'), 'nav.fed', 'unbekannter Schlüssel kommt als Schlüssel zurück')
  assert.equal(t('nav'), 'nav', 'Zwischenknoten ist kein Text')
  assert.equal(hasText('nav.feed.tiefer'), false)
  assert.equal(errorText('rate_limited', { retry_after: 30 }), 'Too many requests. Try again in 30 s.')
  assert.equal(errorText('rate_limited'), 'Too many requests. Try again in … s.')

  const markdown = [
    '# Fehler-Codes',
    '',
    '| Code | HTTP | Bedeutung |',
    '|------|------|-----------|',
    '| `validation_failed` | 422 | Eingabe ungültig |',
    '| `not_found` | 404 | Ressource existiert nicht |',
    '| `rate_limited` | 429 | Zu viele Anfragen; detail.retry_after (Sekunden) |',
  ].join('\n')

  const codes = parseErrorCodes(markdown)
  assert.deepEqual(codes, ['validation_failed', 'not_found', 'rate_limited'])
  assert.deepEqual(codes.filter((c) => !hasText(`errors.${c}`)), [])

  // Das Backend bekommt einen neuen Code, die Texte wurden vergessen: Genau das fängt der Test.
  const withNewCode = parseErrorCodes(markdown + '\n| `card_declined` | 402 | Karte abgelehnt |')
  assert.deepEqual(withNewCode.filter((c) => !hasText(`errors.${c}`)), ['card_declined'])

  console.log('ok: t(), Platzhalter, Fehlercodes aus der Doku gegen die Texte geprüft')
}
