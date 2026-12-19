/*
 * Vorschaukarte (Open-Graph-Bild) zur Bauzeit aus JSX erzeugen (Next.js)
 *
 * Wozu:      Wer einen Link in Mail, Messenger oder LinkedIn teilt, sieht eine Vorschaukarte, bevor er
 *            klickt. Ohne og:image steht dort ein grauer Kasten. Statt Bilder von Hand zu exportieren,
 *            zeichnet eine Funktion die Karte aus JSX; jede Route übergibt nur ihre Texte.
 * Ablauf:    1. renderOg({ name, headline, facts }) baut ein JSX-Layout und gibt eine ImageResponse
 *               (1200×630 PNG) zurück. Schriften werden als TTF von der Platte gelesen.
 *            2. Eine Datei `opengraph-image.tsx` im Routen-Ordner exportiert `alt`, `size`,
 *               `contentType` und als default eine Funktion, die renderOg() aufruft.
 *            3. Next rendert das Bild beim Bauen und setzt die Meta-Tags og:image, og:image:width,
 *               og:image:height, og:image:alt selbst in den <head> der Route.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/og/render.tsx, app/(site)/opengraph-image.tsx,
 *            app/(site)/about/opengraph-image.tsx
 * Braucht:   next 16 (next/og, bringt Satori mit), zwei TTF-Dateien unter assets/og/ (Namen unten).
 * Starten:   Als `app/opengraph-image.tsx` ins Next-Projekt legen, TTFs nach assets/og/ kopieren, dann
 *            `npx next build && npx next start` und http://localhost:3000/opengraph-image öffnen.
 *            Bei mehreren Routen renderOg() nach lib/og/render.tsx auslagern; jede Route behält nur
 *            die vier Exporte am Dateiende.
 * Geprüft:   ja, am 2026-11-15 in einer Mini-App mit Next 16.4.6 (`next build` + `next start`, mit den
 *            Liberation-Schriften als TTF): /opengraph-image liefert ein PNG mit 1200×630, die Seite
 *            enthält og:image samt Breite, Höhe und Alt-Text; `tsc --noEmit --strict`.
 */
import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const OG_SIZE = { width: 1200, height: 630 }; // das Format, das alle großen Plattformen zeigen
export const OG_TYPE = 'image/png';

// Satori (der Renderer hinter ImageResponse) kennt keine CSS-Variablen und kein Stylesheet der Seite.
// Die Farben müssen hier als feste Werte stehen. Wechselt die Palette der Seite, muss diese Liste
// von Hand mitwandern; darum liegt sie an einer Stelle und trägt die Token-Namen im Kommentar.
const PAPER = '#353941'; // --paper
const INK = '#dedfe1'; // --ink
const MUTED = '#94aee7'; // --muted
const GRID = '#464a51'; // --line-soft
const ACCENT = '#90b8f8'; // --accent

// Satori liest TTF und OTF (auch WOFF), aber kein WOFF2. Die Webfonts der Seite sind fast immer
// WOFF2, also liegen für das Bild eigene TTF-Dateien bereit. Sie werden nur beim Rendern auf dem
// Server gelesen und nie an den Browser geschickt, darum NICHT unter public/ ablegen.
// process.cwd() ist beim Bauen die Projektwurzel.
const font = (file: string) => readFile(join(process.cwd(), 'assets/og', file));

export async function renderOg({ name, headline, facts = [] }: { name: string; headline: string; facts?: string[] }) {
  const [display, mono] = await Promise.all([font('Display-Bold.ttf'), font('Mono-Regular.ttf')]);
  const STEP = 60;

  return new ImageResponse(
    (
      // Satori kann nur einen Teil von CSS: Flexbox ja, Grid nein. Wichtigste Regel: Jedes Element
      // mit MEHR ALS EINEM Kind braucht ausdrücklich display: 'flex' (oder 'none'), sonst bricht
      // das Rendern mit einer Fehlermeldung ab. Stile stehen als style-Objekt, Klassen gibt es nicht.
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          padding: 72,
          background: PAPER,
          color: INK,
          fontFamily: 'Display',
        }}
      >
        {/* Raster als Hintergrund. Im Browser wären das zwei gestapelte linear-gradient-Hintergründe;
            die rendert Satori nicht. Also einzelne 1-px-Linien als absolut gesetzte divs. */}
        <div style={{ display: 'flex', position: 'absolute', top: 0, left: 0, width: OG_SIZE.width, height: OG_SIZE.height }}>
          {Array.from({ length: Math.ceil(OG_SIZE.width / STEP) }, (_, i) => (
            <div key={`v${i}`} style={{ position: 'absolute', top: 0, left: i * STEP, width: 1, height: OG_SIZE.height, background: GRID }} />
          ))}
          {Array.from({ length: Math.ceil(OG_SIZE.height / STEP) }, (_, i) => (
            <div key={`h${i}`} style={{ position: 'absolute', left: 0, top: i * STEP, width: OG_SIZE.width, height: 1, background: GRID }} />
          ))}
        </div>

        {/* position: relative hebt den Inhalt über das absolut gesetzte Raster. */}
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, position: 'relative' }}>
          <div style={{ fontFamily: 'Mono', fontSize: 22, letterSpacing: 4, textTransform: 'uppercase', color: ACCENT }}>{name}</div>

          {/* maxWidth lässt lange Überschriften umbrechen, statt aus dem Bild zu laufen. Große Schrift:
              die Karte wird in Chats oft nur 300 px breit angezeigt. */}
          <div style={{ display: 'flex', marginTop: 26, maxWidth: 940, fontSize: 86, lineHeight: 1.05, letterSpacing: -2 }}>{headline}</div>

          {/* Abstandhalter: schiebt alles Folgende an den unteren Rand. */}
          <div style={{ flex: 1 }} />

          <div style={{ display: 'flex', width: 220, height: 2, marginBottom: 26, background: ACCENT }} />

          {facts.length > 0 ? (
            <div style={{ display: 'flex', gap: 28, fontFamily: 'Mono', fontSize: 26, color: MUTED }}>
              {facts.map((fact, i) => (
                // Punkt + Text sind zwei Kinder: wieder display: flex.
                <div key={i} style={{ display: 'flex' }}>
                  {i > 0 ? <span style={{ marginRight: 28 }}>·</span> : null}
                  {fact}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    ),
    {
      ...OG_SIZE,
      // name = der Wert, der oben bei fontFamily steht. Gewicht und Stil müssen zur Datei passen;
      // Satori erzeugt kein künstliches Fett. Ohne `fonts` nimmt next/og eine eingebaute Schrift.
      fonts: [
        { name: 'Display', data: display, weight: 700, style: 'normal' },
        { name: 'Mono', data: mono, weight: 400, style: 'normal' },
      ],
    },
  );
}

// ---------- Ab hier: der Teil, der in JEDER opengraph-image.tsx steht ----------

// Diese drei Exporte liest Next beim Bauen und macht daraus die Meta-Tags. Die Namen sind fest.
export const alt = 'Erika Musterfrau, Software-Entwicklerin'; // og:image:alt, Text für Vorlesehilfen
export const size = OG_SIZE; // og:image:width / og:image:height
export const contentType = OG_TYPE;

// Ohne dynamische Daten (params, cookies, fetch ohne Cache) wird das Bild beim Bauen einmal erzeugt
// und danach als statische Datei ausgeliefert.
export default function Image() {
  return renderOg({
    name: 'Erika Musterfrau',
    headline: 'Software-Entwicklerin',
    facts: ['Wien', 'ab sofort', 'Vollzeit'],
  });
}

/*
 * Damit die Karte überall erscheint:
 * - `metadataBase` im Root-Layout setzen (export const metadata = { metadataBase: new URL('https://example.com') }).
 *   Plattformen verlangen eine absolute Bild-Adresse; ohne metadataBase warnt Next beim Bauen und
 *   nimmt ersatzweise eine Adresse an (z. B. http://localhost:3000), die in Produktion nicht stimmt.
 * - Eine opengraph-image.tsx gilt für ihren Ordner und alle Unterrouten, bis eine tiefere sie ersetzt.
 * - Für X/Twitter dieselbe Datei als twitter-image.tsx ablegen oder dort re-exportieren.
 * - Plattformen merken sich Vorschaubilder lange. Nach Änderungen mit deren Prüfwerkzeug neu abrufen lassen.
 */
