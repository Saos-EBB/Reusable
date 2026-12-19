/*
 * Mehrsprachige statische Rechtsseiten (Impressum, Datenschutz): alle Sprachen im HTML, Build-Teil
 *
 * Wozu:      Rechtstexte müssen ohne JS lesbar sein, für Crawler im HTML stehen und sollen trotzdem
 *            der Sprachwahl der Seite folgen. Statt sie per JS nachzuladen, schreibt der Build ALLE
 *            Sprachen als eigene Blöcke ins HTML; die erste ist sichtbar, die anderen `hidden`.
 *            Ein kleines Skript (mehrsprachige-rechtsseiten.ts) zeigt danach die gewählte Sprache.
 *            Mehrere Seiten teilen sich einen Datenschutztext; Abschnitte, die eine Seite nicht
 *            betreffen (z. B. "Eingebettete Videos"), lassen sich pro Seite abwählen.
 * Ablauf:    1. Die Texte liegen als Daten: Dokument → Sprache → { title, html }. Kein Rechtstext im Plugin.
 *            2. Die Seite trägt data-doc="DATENSCHUTZ" und den Platzhalter-Kommentar "legal-content".
 *            3. transformIndexHtml (order "pre") ersetzt den Platzhalter durch einen
 *               <div lang data-legal> pro Sprache; alle außer der ersten mit `hidden`.
 *            4. selectSections() trennt den Text an <h2> und wirft Abschnitte weg, deren Überschrift
 *               auf ein Muster aus `hide` passt. Text vor dem ersten <h2> bleibt immer.
 *            5. Optional ein Hinweis je Sprache hinter dem Text ("Übersetzung, maßgeblich ist …").
 * Herkunft:  myWebLib: webLab/vite-plugins/legal-markup.ts (aus eigenes Projekt (privat): vite.config.ts)
 * Braucht:   vite (geprüft mit 8.x). Gehört zu mehrsprachige-rechtsseiten.ts und .html.
 * Starten:   als vite.config.ts neben mehrsprachige-rechtsseiten.html (als index.html), Beispieltexte
 *            stehen unten; `npx vite build`, dann dist/index.html ansehen.
 * Geprüft:   ja, am 2026-12-02 mit vite 8 (`vite build`): dist/index.html enthält die Blöcke de
 *            (sichtbar) und en (hidden), der abgewählte Abschnitt fehlt in beiden, der Hinweis steht
 *            nur unter en; mit Playwright siehe mehrsprachige-rechtsseiten.ts.
 */
import { defineConfig, type Plugin } from "vite";

export interface LegalText { title: string; html: string }
/** Dokument → Sprache → Text. */
export type LegalTexts = Record<string, Record<string, LegalText>>;

export interface LegalMarkupOptions {
  texts: LegalTexts;
  /** Reihenfolge der Sprachen; die erste ist ohne JS sichtbar. */
  langs: string[];
  /** Nur Seiten, deren Dateipfad dies enthält (z. B. "pages/legal/"). */
  pages?: string;
  /** Je Dokument: Abschnitte weglassen, deren <h2>-Überschrift auf ein Muster passt. */
  hide?: Record<string, RegExp[]>;
  /** Hinweis je Sprache hinter dem Text. */
  notes?: Record<string, string>;
  placeholder?: string;
}

/** Entfernt Abschnitte (am <h2> getrennt), deren Überschrift auf ein Muster passt. */
export function selectSections(html: string, hide: RegExp[] = []): string {
  const [head, ...sections] = html.split("<h2>");
  // Das Muster prüft den ganzen Abschnitt ab der Überschrift; mit ^ also nur die Überschrift selbst.
  return [head, ...sections.filter((s) => !hide.some((re) => re.test(s)))].join("<h2>");
}

export function legalBlocks(o: LegalMarkupOptions, doc: string): string {
  return o.langs
    .map((lang, i) => {
      const t = o.texts[doc]?.[lang];
      // Lieber den Build abbrechen als eine Rechtsseite ohne Text ausliefern.
      if (!t) throw new Error(`legal-markup: kein Text für ${doc}/${lang}`);
      const note = o.notes?.[lang] ? `<p class="legal-note">${o.notes[lang]}</p>` : "";
      // lang am Block: Screenreader lesen jede Fassung in ihrer Sprache vor.
      return `<div lang="${lang}" data-legal="${lang}"${i === 0 ? "" : " hidden"}>${selectSections(t.html, o.hide?.[doc])}${note}</div>`;
    })
    .join("");
}

export function legalMarkup(o: LegalMarkupOptions): Plugin {
  const placeholder = o.placeholder ?? "<!-- legal-content -->";
  return {
    name: "legal-markup",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        const doc = /data-doc="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
        if (!doc || (o.pages && !ctx.filename.replace(/\\/g, "/").includes(o.pages))) return html;
        // Funktion als Ersatz: "$&" o. Ä. im Rechtstext würde sonst als Muster gelesen.
        return html.replace(placeholder, () => legalBlocks(o, doc));
      },
    },
  };
}

// ── Beispiel: Texte als Daten (im Projekt eigene Datei, HTML ist vertrauenswürdig: aus dem Repo) ──
const TEXTS: LegalTexts = {
  DATENSCHUTZ: {
    de: {
      title: "Datenschutz",
      html: "<p>Verantwortlich: Beispiel GmbH.</p><h2>Server-Logs</h2><p>Der Hoster speichert IP-Adressen 7 Tage.</p><h2>Eingebettete Videos</h2><p>Videos laden erst nach Zustimmung.</p>",
    },
    en: {
      title: "Privacy",
      html: "<p>Controller: Beispiel GmbH.</p><h2>Server logs</h2><p>The host keeps IP addresses for 7 days.</p><h2>Embedded videos</h2><p>Videos load only after consent.</p>",
    },
  },
};

export default defineConfig({
  plugins: [
    legalMarkup({
      texts: TEXTS,
      langs: ["de", "en"],
      // Diese Seite bettet keine Videos ein: den Abschnitt in allen Sprachen weglassen.
      hide: { DATENSCHUTZ: [/^Eingebettete Videos/, /^Embedded videos/] },
      notes: { en: "Translation; the German version is binding." },
    }),
  ],
});
