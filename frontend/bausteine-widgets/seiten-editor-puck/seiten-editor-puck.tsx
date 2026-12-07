/*
 * Seiten-Editor für den Owner mit Puck: nur freigegebene Blöcke, Werte nur aus Tokens, Entwurf → Freigabe
 *
 * Wozu:      Der Kunde (Owner) soll Texte, Bilder und Reihenfolge seiner Seite selbst ändern, ohne Code und
 *            ohne das Design kaputt zu machen. Puck ist ein Drag-and-drop-Editor als React-Komponente: er
 *            ordnet nur die Blöcke an, die man ihm in einer Config gibt, und speichert die Seite als JSON.
 * Ablauf:    1. `config` listet die erlaubten Blöcke. Felder sind Text oder Auswahl aus festen Werten
 *               (Token-Namen), nie freie Farben, Abstände oder HTML.
 *            2. Editor: <Puck onPublish> schickt das JSON an den Server, der es als ENTWURF speichert
 *               (nicht live). Vorschau = <Render> mit dem Entwurf.
 *            3. Server prüft das JSON mit `pruefeSeite()` gegen dieselbe Blockliste, bevor er speichert:
 *               der Browser ist nicht vertrauenswürdig, auch nicht der des Owners.
 *            4. Freigeben = Entwurf wird neue Live-Version; alte Versionen bleiben zum Zurückrollen.
 *            5. Öffentliche Seite: <Render config data={live} />, ohne Editor-Code.
 * Herkunft:  Puck (puckeditor/puck, MIT), Paket @puckeditor/core 0.24.2, README (Puck, Render, onPublish).
 *            Idee „Owner ändert nur Daten, nie Code“ aus myWebLib AGENTS.md (Design nur über Tokens).
 *            Eigene Datei.
 * Braucht:   npm i @puckeditor/core@0.24 react@19 react-dom@19 (Puck-Peer: react 18 oder 19)
 * Starten:   npx tsx seiten-editor-puck.tsx (Selbsttest: rendert eine Beispielseite serverseitig, prüft
 *            pruefeSeite mit guten und bösen Daten). Im Projekt: Editor-Seite hinter Login + Rolle owner.
 * Geprüft:   ja, am 2026-12-07 mit npx tsx seiten-editor-puck.tsx (@puckeditor/core 0.24.2, react 19,
 *            Node 22.23) und tsc --noEmit --strict. Den Editor selbst (Drag and drop im Browser) nicht.
 *
 * Fallstricke:
 *   - Puck speichert, was der Browser schickt. Ohne Prüfung auf dem Server kann ein manipulierter
 *     Request jeden Block-Typ und jeden Wert einschleusen. Deshalb pruefeSeite() vor dem Speichern.
 *   - Bild-URLs nie frei eingeben lassen: nur aus der eigenen Medienliste wählen (hier `MEDIEN`).
 *     Sonst landen fremde Hosts (Tracking) oder javascript:-URLs auf der Seite.
 *   - Editor-CSS (`@puckeditor/core/puck.css`) nur auf der Editor-Seite laden, nicht auf der Live-Seite.
 *   - Ändert sich ein Block (Feld umbenannt), alte Seiten-JSONs migrieren; Puck hat dafür eigene
 *     Migrations-Helfer (siehe Doku „Data Migration“).
 *   - Puck Cloud (gehosteter Seitenspeicher, Auth, AI per `npx @puckeditor/core add …`) nicht verwenden:
 *     die Seiten des Mandanten bleiben in seiner eigenen Datenbank. Nur das MIT-Paket nutzen.
 */
import { Puck, Render, type Config, type Data } from '@puckeditor/core';
import { renderToString } from 'react-dom/server';

// ---- erlaubte Werte: Token-Namen, keine Rohwerte ----
const AUSRICHTUNG = ['links', 'mitte'] as const;
const FLAECHE = ['standard', 'akzent', 'gedaempft'] as const;
// Im Projekt kommt die Liste aus dem Medien-Modul (nur hochgeladene, geprüfte Bilder des Mandanten).
const MEDIEN = ['/medien/laden-aussen.webp', '/medien/team.webp'] as const;

type Props = {
  Hero: { titel: string; text: string; ausrichtung: (typeof AUSRICHTUNG)[number]; flaeche: (typeof FLAECHE)[number] };
  Textblock: { text: string };
  Bild: { src: (typeof MEDIEN)[number]; alt: string };
};

const auswahl = <T extends readonly string[]>(werte: T) =>
  werte.map(w => ({ label: w, value: w }));

export const config: Config<Props> = {
  components: {
    Hero: {
      fields: {
        titel: { type: 'text' },
        text: { type: 'textarea' },
        ausrichtung: { type: 'radio', options: auswahl(AUSRICHTUNG) },
        flaeche: { type: 'select', options: auswahl(FLAECHE) },
      },
      defaultProps: { titel: 'Überschrift', text: '', ausrichtung: 'links', flaeche: 'standard' },
      // Klassen statt Inline-Styles: die Werte dahinter stehen nur in den Tokens (CSS-Variablen).
      render: ({ titel, text, ausrichtung, flaeche }) => (
        <section className={`hero hero--${ausrichtung} flaeche--${flaeche}`}>
          <h1>{titel}</h1>
          {text && <p>{text}</p>}
        </section>
      ),
    },
    Textblock: {
      fields: { text: { type: 'textarea' } },
      defaultProps: { text: '' },
      render: ({ text }) => <p className="textblock">{text}</p>,
    },
    Bild: {
      fields: {
        src: { type: 'select', options: auswahl(MEDIEN) },
        alt: { type: 'text' },
      },
      defaultProps: { src: MEDIEN[0], alt: '' },
      render: ({ src, alt }) => <img className="bild" src={src} alt={alt} loading="lazy" />,
    },
  },
};

// ---- Server: Seite prüfen, bevor sie als Entwurf gespeichert wird ----
const REGELN: Record<string, Record<string, (v: unknown) => boolean>> = {
  Hero: {
    titel: v => typeof v === 'string' && v.length > 0 && v.length <= 120,
    text: v => typeof v === 'string' && v.length <= 2000,
    ausrichtung: v => (AUSRICHTUNG as readonly unknown[]).includes(v),
    flaeche: v => (FLAECHE as readonly unknown[]).includes(v),
  },
  Textblock: { text: v => typeof v === 'string' && v.length <= 10000 },
  Bild: {
    src: v => (MEDIEN as readonly unknown[]).includes(v),
    alt: v => typeof v === 'string' && v.trim().length > 0 && v.length <= 200, // alt ist Pflicht
  },
};

export function pruefeSeite(daten: unknown): string[] {
  const fehler: string[] = [];
  const d = daten as Partial<Data>;
  if (!d || !Array.isArray(d.content)) return ['content fehlt'];
  if (d.content.length > 100) fehler.push('zu viele Blöcke');
  d.content.forEach((block, i) => {
    const regeln = REGELN[block?.type as string];
    if (!regeln) return void fehler.push(`#${i}: Block-Typ ${String(block?.type)} nicht erlaubt`);
    const { id, ...props } = (block.props ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string') fehler.push(`#${i}: id fehlt`);
    for (const k of Object.keys(props)) if (!regeln[k]) fehler.push(`#${i}: Feld ${k} nicht erlaubt`);
    for (const [k, ok] of Object.entries(regeln)) if (!ok(props[k])) fehler.push(`#${i}: ${k} ungültig`);
  });
  return fehler;
}

// ---- Editor-Seite (Client, hinter Login + Rolle owner) ----
export function Editor({ entwurf }: { entwurf: Data }) {
  const speichern = async (data: Data) => {
    const res = await fetch('/api/studio/entwurf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) alert('Nicht gespeichert: ' + (await res.text()));
  };
  return <Puck config={config} data={entwurf} onPublish={speichern} />;
}

// ---- Live-Seite: nur Render, kein Editor ----
export const Seite = ({ live }: { live: Data }) => <Render config={config} data={live} />;

// ---- Selbsttest ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const beispiel: Data = {
    root: { props: {} },
    content: [
      { type: 'Hero', props: { id: 'h1', titel: 'Bäckerei Mayr', text: 'Seit 1952.', ausrichtung: 'mitte', flaeche: 'akzent' } },
      { type: 'Bild', props: { id: 'b1', src: '/medien/team.webp', alt: 'Das Team vor dem Laden' } },
    ],
  };
  const html = renderToString(<Seite live={beispiel} />);
  console.log(html);
  if (!html.includes('hero--mitte') || !html.includes('Bäckerei Mayr') || !html.includes('/medien/team.webp')) {
    throw new Error('Render unvollständig');
  }
  if (pruefeSeite(beispiel).length) throw new Error('gültige Seite abgelehnt');

  const boese = {
    content: [
      { type: 'Skript', props: { id: 'x', code: 'alert(1)' } },
      { type: 'Bild', props: { id: 'b2', src: 'javascript:alert(1)', alt: '' } },
      { type: 'Hero', props: { id: 'h2', titel: 'x', text: '', ausrichtung: 'links', flaeche: 'standard', style: 'color:red' } },
    ],
  };
  const f = pruefeSeite(boese);
  console.log(f);
  for (const erwartet of ['Skript nicht erlaubt', 'src ungültig', 'alt ungültig', 'Feld style nicht erlaubt']) {
    if (!f.some(z => z.includes(erwartet))) throw new Error('nicht erkannt: ' + erwartet);
  }
  console.log('ok');
}
