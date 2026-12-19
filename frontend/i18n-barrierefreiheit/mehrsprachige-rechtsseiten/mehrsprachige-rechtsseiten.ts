/*
 * Mehrsprachige statische Rechtsseiten: Browser-Teil (gewählte Sprache zeigen)
 *
 * Wozu:      Der Build hat alle Sprachen als [data-legal]-Blöcke ins HTML geschrieben, die erste sichtbar
 *            (mehrsprachige-rechtsseiten.vite.ts). Hier wird nur noch umgeschaltet: Block der aktuellen
 *            Sprache zeigen, die anderen verstecken, Seitentitel anpassen. Ohne JS bleibt die erste
 *            Sprache lesbar, mit JS gibt es kein Nachladen und kein Flackern durch Netzwerk.
 * Ablauf:    1. initLegalPage() bekommt, woher die Sprache kommt (currentLang) und welches Ereignis
 *               einen Wechsel meldet. Die Sprachwahl selbst gehört der Seite, nicht diesem Modul.
 *            2. show(): jeder Block bekommt hidden, außer dem der aktuellen Sprache.
 *            3. Titel je Dokument (body[data-doc]) und Sprache, optional mit Zusatz.
 *            4. Gibt es für die Sprache keinen Block, bleibt der erste sichtbar (nie eine leere Seite).
 * Herkunft:  myWebLib: webLab/legal/legal.ts (aus eigenes Projekt (privat): pages/legal/legal.ts)
 * Braucht:   nichts. Gehört zu mehrsprachige-rechtsseiten.vite.ts und .html.
 * Starten:   siehe mehrsprachige-rechtsseiten.vite.ts (Vite übersetzt dieses Modul beim Build).
 * Geprüft:   ja, am 2026-12-02: tsc --strict (lib dom.iterable); mit Playwright (headless Chromium) gegen `vite preview`: ohne JS ist
 *            nur der deutsche Text sichtbar; mit JS und Sprache en der englische samt Titel "Privacy";
 *            Umschalten per Ereignis wechselt Block und Titel; unbekannte Sprache zeigt Deutsch.
 */

export interface LegalPageOptions {
  /** Aktuelle Sprache. */
  currentLang(): string;
  /** Ereignisname, der bei Sprachwechsel auf document feuert. */
  langEvent: string;
  /** Seitentitel je Dokument und Sprache. */
  titles?: Record<string, Record<string, string>>;
  titleSuffix?: string;
}

export function initLegalPage(o: LegalPageOptions): void {
  const show = () => {
    const blocks = [...document.querySelectorAll<HTMLElement>("[data-legal]")];
    const want = o.currentLang();
    // Fehlt die Sprache, die erste nehmen: Sie ist auch die Fassung ohne JS.
    const lang = blocks.some((el) => el.dataset.legal === want) ? want : blocks[0]?.dataset.legal;
    blocks.forEach((el) => { el.hidden = el.dataset.legal !== lang; });
    const title = lang ? o.titles?.[document.body.dataset.doc ?? ""]?.[lang] : undefined;
    if (title) document.title = o.titleSuffix ? `${title} · ${o.titleSuffix}` : title;
  };
  document.addEventListener(o.langEvent, show);
  show();
}
