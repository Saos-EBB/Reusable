/*
 * Kleines Ausgabe-Terminal im Browser, das ANSI-Farbcodes versteht und die Schrift einpasst
 *
 * Wozu:      Die Ausgabe eines Konsolenprogramms (hier z. B. per WebAssembly oder WebSocket geliefert)
 *            soll auf einer Webseite so aussehen wie im Terminal: mit Farben, in fester Zeichenbreite und
 *            ohne seitliches Scrollen. Eine volle Terminal-Emulation (Cursor, Löschen) ist dafür zu viel;
 *            es reichen die Farbcodes („SGR“, ESC [ … m).
 * Ablauf:    1. write(text) sammelt nur. Einmal pro Frame wird alles Gesammelte verarbeitet.
 *            2. Der Parser zerlegt den Text in Stücke gleicher Formatierung; ein am Blockende
 *               abgeschnittener Code wartet auf den nächsten Block.
 *            3. Jedes Stück wird ein <span> mit Farbe; alle Spans eines Frames gehen als ein Fragment ins <pre>.
 *            4. Die Schrift schrumpft, bis die breiteste Zeile in die Box passt (bis zu einer Untergrenze).
 *               Sehr lange Zeilen gelten als Fließtext und brechen um. Ein ResizeObserver passt neu ein.
 * Herkunft:  eigenes Projekt (privat): src/projects/widgets/terminal.ts
 * Braucht:   nichts.
 * Starten:   node ansi-terminal-im-browser.ts        (prüft nur den Parser)
 *            Im Browser: npx tsc --target es2022 --module es2022 ansi-terminal-im-browser.ts, dann eine Seite mit
 *            <body data-demo><script type="module" src="ansi-terminal-im-browser.js"></script> über http://localhost öffnen.
 * Geprüft:   ja, am 2026-11-15 mit node ansi-terminal-im-browser.ts (Node 22), tsc --strict und Playwright
 *            (Chromium headless): 200 write()-Aufrufe ergeben ein DOM-Update, Farben stimmen, die Schrift
 *            schrumpft für eine breite Zeile und wächst nach Vergrößern der Box wieder, Fließtext bricht um.
 */

// ---- Parser: ohne DOM, deshalb auch in Node testbar --------------------------------------------

export interface Style {
  fg: string | null
  bg: string | null
  bold: boolean
}
export interface Segment extends Style {
  text: string
}

// Die 16 Grundfarben als CSS-Variablen statt fester Werte: So folgt das Terminal dem Farbschema der Seite
// (hell/dunkel), ohne dass das Skript davon weiß. Die Seite definiert --term-0 … --term-15.
const PALETTE = Array.from({ length: 16 }, (_, i) => `var(--term-${i})`)
const ESC = '\u001b'

export class AnsiParser {
  private style: Style = { fg: null, bg: null, bold: false }
  private pending = '' // angefangener Code vom Ende des letzten Blocks

  /** Verarbeitet einen Block und liefert die Textstücke mit der jeweils gültigen Formatierung. */
  feed(chunk: string): Segment[] {
    const text = this.pending + chunk
    this.pending = ''
    const segments: Segment[] = []
    let plain = ''
    const emit = () => {
      if (plain) segments.push({ text: plain, ...this.style })
      plain = ''
    }

    for (let i = 0; i < text.length; i++) {
      if (text[i] !== ESC) {
        plain += text[i]
        continue
      }
      // Eine Sequenz ist ESC [ Parameter Schlussbuchstabe. Programme schreiben oft Token für Token, und
      // der Schnitt kann mitten in einer Sequenz liegen. Dann den Rest aufheben statt ihn als Text zu zeigen.
      if (i + 1 >= text.length) {
        this.pending = text.slice(i)
        break
      }
      if (text[i + 1] !== '[') continue // anderes ESC-Kommando: das ESC verschlucken
      const match = /^[0-9;?]*([A-Za-z])/.exec(text.slice(i + 2))
      if (!match) {
        // Bisher nur Ziffern und Strichpunkte bis zum Blockende: unvollständig. Sonst: kaputt, überspringen.
        if (/^[0-9;?]*$/.test(text.slice(i + 2))) {
          this.pending = text.slice(i)
          break
        }
        continue
      }
      const params = match[0].slice(0, -1)
      i += 1 + match[0].length
      if (match[1] !== 'm') continue // Cursor bewegen, Bildschirm löschen usw.: stillschweigend ignorieren
      emit() // das bisherige Stück gehört noch zur alten Formatierung
      this.applySgr(params === '' ? [0] : params.split(';').map(Number)) // ESC[m heißt ESC[0m
    }
    emit()
    return segments
  }

  reset(): void {
    this.style = { fg: null, bg: null, bold: false }
    this.pending = ''
  }

  private applySgr(codes: number[]): void {
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!
      if (code === 0) this.style = { fg: null, bg: null, bold: false }
      else if (code === 1) this.style.bold = true
      else if (code === 22) this.style.bold = false
      else if (code >= 30 && code <= 37) this.style.fg = PALETTE[code - 30]!
      else if (code >= 90 && code <= 97) this.style.fg = PALETTE[code - 90 + 8]! // helle Varianten
      else if (code >= 40 && code <= 47) this.style.bg = PALETTE[code - 40]!
      else if (code >= 100 && code <= 107) this.style.bg = PALETTE[code - 100 + 8]!
      else if (code === 39) this.style.fg = null
      else if (code === 49) this.style.bg = null
      else if (code === 38 || code === 48) {
        // Erweiterte Farbe. Die folgenden Zahlen sind Argumente und dürfen nicht als eigene Codes gelesen
        // werden (sonst würde aus "38;5;31" die Farbe 31).
        if (codes[i + 1] === 2) {
          const rgb = `rgb(${codes[i + 2] ?? 0}, ${codes[i + 3] ?? 0}, ${codes[i + 4] ?? 0})` // 24 Bit
          if (code === 38) this.style.fg = rgb
          else this.style.bg = rgb
          i += 4
        } else if (codes[i + 1] === 5) {
          i += 2 // 256-Farben-Tabelle: hier nicht unterstützt, aber sauber überspringen
        }
      }
    }
  }
}

// ---- Terminal: DOM-Teil ------------------------------------------------------------------------

const MAX_NODES = 2500 // älteste Ausgabe verwerfen, falls ein Programm endlos schreibt
const MIN_FONT_PX = 7 // kleiner wird es nicht; was dann noch zu breit ist, bricht um
const TAB_COLS = 8
// Zeilen bis zu dieser Breite gelten als Layout (Spielbrett, Tabelle) und bestimmen die Schriftgröße.
// Längere Zeilen sind Fließtext: Sie brechen um, statt alles andere winzig zu machen.
const PROSE_COLS = 100

/** `out` ist ein <pre> mit fester Zeichenbreite, `white-space: pre-wrap` und `overflow-y: auto`. */
export class Terminal {
  private parser = new AnsiParser()
  private out: HTMLElement
  private queue = ''
  private frame = 0
  private widths = new Set<number>() // alle bisher gedruckten Zeilenbreiten in Spalten (wenige Werte)
  private lineCols = 0 // Breite der Zeile, die gerade geschrieben wird
  private baseFontPx = 0
  private charRatio = 0 // Zeichenbreite / Schriftgröße der Terminal-Schrift

  constructor(out: HTMLElement) {
    this.out = out
    // Box wird breiter oder schmaler (Handy drehen, Seitenleiste): neu einpassen. Feuert auch einmal
    // direkt nach observe(), und wieder, sobald ein verstecktes Element sichtbar wird.
    new ResizeObserver(() => this.fit()).observe(out)
  }

  write(text: string): void {
    this.queue += text
    // Ein DOM-Update pro Frame. Programme schreiben viele kleine Stücke; ohne Bündeln würde jedes
    // einzelne ein Layout auslösen und die Seite ruckeln.
    if (!this.frame) this.frame = requestAnimationFrame(() => this.flush())
  }

  clear(): void {
    this.out.textContent = ''
    this.queue = ''
    this.parser.reset()
    this.widths.clear()
    this.lineCols = 0
    this.fit()
  }

  private flush(): void {
    this.frame = 0
    const out = this.out
    // Nur mitscrollen, wenn der Mensch ohnehin unten war. Wer hochgescrollt hat, liest gerade.
    // Vor dem Einfügen messen: danach ist man nie mehr „unten“.
    const nearBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40

    const fragment = document.createDocumentFragment()
    for (const segment of this.parser.feed(this.queue)) {
      this.countCols(segment.text)
      const span = document.createElement('span')
      span.textContent = segment.text // textContent, nie innerHTML: Die Ausgabe ist fremder Text
      if (segment.fg) span.style.color = segment.fg
      if (segment.bg) span.style.backgroundColor = segment.bg
      if (segment.bold) span.style.fontWeight = '700'
      fragment.appendChild(span)
    }
    this.queue = ''
    out.appendChild(fragment)
    this.fit()
    while (out.childNodes.length > MAX_NODES) out.firstChild!.remove()
    if (nearBottom) out.scrollTop = out.scrollHeight
  }

  private countCols(text: string): void {
    // for…of zählt Unicode-Zeichen, nicht UTF-16-Einheiten (Rahmenzeichen, Emoji).
    for (const char of text) {
      if (char === '\n' || char === '\r') {
        if (this.lineCols) this.widths.add(this.lineCols)
        this.lineCols = 0
      } else if (char === '\t') this.lineCols += TAB_COLS - (this.lineCols % TAB_COLS)
      else this.lineCols++
    }
  }

  /** Schriftgröße, bei der die breiteste Layout-Zeile passt: nie größer als im CSS, nie kleiner als MIN_FONT_PX. */
  private fit(): void {
    const out = this.out
    if (!this.baseFontPx) {
      out.style.fontSize = '' // eigene Angabe entfernen, damit der Wert aus dem CSS gemessen wird
      this.baseFontPx = parseFloat(getComputedStyle(out).fontSize) || 12
    }
    const computed = getComputedStyle(out)
    const width = out.clientWidth - parseFloat(computed.paddingLeft) - parseFloat(computed.paddingRight)
    if (width <= 0) return // versteckt (display: none): Der ResizeObserver meldet sich, wenn es sichtbar wird
    if (!this.charRatio) {
      // Zeichenbreite einmal ausmessen statt raten: 100 Zeichen in der echten Schrift, unsichtbar.
      const probe = document.createElement('span')
      probe.textContent = '0'.repeat(100)
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:inherit;font-size:${this.baseFontPx}px`
      out.appendChild(probe)
      this.charRatio = probe.getBoundingClientRect().width / 100 / this.baseFontPx || 0.6
      probe.remove()
    }
    let cols = this.lineCols <= PROSE_COLS ? this.lineCols : 0 // die angefangene Zeile zählt mit
    for (const w of this.widths) if (w <= PROSE_COLS && w > cols) cols = w
    const fitPx = cols ? width / (cols * this.charRatio) : this.baseFontPx
    // Auf Zehntel abrunden: Aufrunden könnte die Zeile um einen Pixelbruchteil zu breit machen.
    const px = Math.max(MIN_FONT_PX, Math.min(this.baseFontPx, Math.floor(fitPx * 10) / 10))
    out.style.fontSize = `${px}px`
  }
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Prüfung fehlgeschlagen: ' + message)
}

if (typeof document === 'undefined') {
  // Node: nur der Parser.
  const parser = new AnsiParser()
  const first = parser.feed(`normal ${ESC}[1;31mrot fett${ESC}[0m wieder normal`)
  check(first.length === 3, 'drei Stücke')
  check(first[1]!.text === 'rot fett' && first[1]!.fg === 'var(--term-1)' && first[1]!.bold, 'rot und fett')
  check(first[2]!.fg === null && !first[2]!.bold, 'Reset')

  // Code über die Blockgrenze: "ESC[3" kommt jetzt, "2mgrün" im nächsten Block.
  check(parser.feed(`a${ESC}[3`).map((s) => s.text).join('') === 'a', 'angefangener Code wird nicht gezeigt')
  const second = parser.feed('2mgrün')
  check(second.length === 1 && second[0]!.text === 'grün' && second[0]!.fg === 'var(--term-2)', 'Code über die Blockgrenze')

  const rgb = parser.feed(`${ESC}[38;2;255;128;0;48;2;0;0;0mx`)
  check(rgb[0]!.fg === 'rgb(255, 128, 0)' && rgb[0]!.bg === 'rgb(0, 0, 0)', '24-Bit-Farben')
  check(parser.feed(`${ESC}[0;38;5;31my`)[0]!.fg === null, '256-Farben-Code wird übersprungen, 31 nicht als Rot gelesen')
  check(parser.feed(`${ESC}[97;104mz`)[0]!.bg === 'var(--term-12)', 'helle Hintergrundfarbe')
  check(parser.feed(`${ESC}[2J${ESC}[Hneu`).map((s) => s.text).join('') === 'neu', 'Cursor-Codes werden ignoriert')
  check(parser.feed(`${ESC}[my`)[0]!.bg === null, 'ESC[m setzt zurück')
  console.log('ok: Parser (Farben, Reset, Blockgrenze, 24 Bit, fremde Codes)')
} else if (document.body?.dataset.demo !== undefined) {
  document.head.insertAdjacentHTML(
    'beforeend',
    `<style>
      :root { --term-0:#1e1e1e; --term-1:#cd3131; --term-2:#0dbc79; --term-3:#e5e510; --term-4:#2472c8; --term-5:#bc3fbc;
              --term-6:#11a8cd; --term-7:#e5e5e5; --term-8:#666; --term-9:#f14c4c; --term-10:#23d18b; --term-11:#f5f543;
              --term-12:#3b8eea; --term-13:#d670d6; --term-14:#29b8db; --term-15:#fff; }
      /* pre-wrap: Leerzeichen und Umbrüche bleiben, zu lange Zeilen brechen trotzdem um (kein seitliches Scrollen). */
      #term { font: 14px/1.3 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; overflow-y: auto;
              width: 420px; height: 240px; margin: 0; padding: 8px; box-sizing: border-box; background: #111; color: var(--term-7); }
    </style>`,
  )
  document.body.insertAdjacentHTML('beforeend', '<pre id="term"></pre>')
  const terminal = new Terminal(document.getElementById('term')!)
  ;(window as unknown as { terminal: Terminal }).terminal = terminal
  terminal.write(`${ESC}[1mSpielbrett${ESC}[0m\n`)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 8; col++) terminal.write(`${ESC}[${(row + col) % 2 ? 41 : 44}m  ${ESC}[0m`)
    terminal.write('\n')
  }
  terminal.write(`${ESC}[32mgrün${ESC}[0m und ${ESC}[38;2;255;128;0morange${ESC}[0m\n`)
}
