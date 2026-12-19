/*
 * Vollbild-Sheet auf dem Handy, das die Zurück-Geste schließt
 *
 * Wozu:      Auf dem Handy wischt man „zurück“, um etwas zu schließen. Ein Overlay ohne eigenen
 *            Verlaufseintrag verlässt dabei die ganze Seite. Hier bekommt das Sheet beim Öffnen einen
 *            History-Eintrag; die Zurück-Geste nimmt nur diesen weg und das Sheet geht zu.
 * Ablauf:    1. Öffnen: Inhalt ins eine Sheet-Element setzen, Scroll der Seite sperren, Fokus auf
 *               „Zurück“, `history.pushState({ sheet: id })`.
 *            2. `popstate` ist der EINZIGE Ort, der das Sheet versteckt (bzw. bei „Vorwärts“ wieder zeigt).
 *            3. Zurück-Knopf und Esc rufen `history.back()`. Das löst `popstate` aus, also denselben Weg
 *               wie die Geste. So bleibt nie ein toter Verlaufseintrag übrig.
 *            4. Beim Schließen geht der Fokus zurück an den Öffner.
 * Herkunft:  eigenes Projekt (privat): src/projects/project-sheet.ts
 * Braucht:   nichts. Geprüft mit TypeScript 6. Gehört zu mobil-sheet-zurueck-geste.html und .css.
 *            Im Original zusätzlich lenis (Smooth-Scroll): dort `lenis.stop()` / `lenis.start()`
 *            neben der Klasse am <html>.
 * Starten:   npx tsc --target es2022 --module es2022 mobil-sheet-zurueck-geste.ts
 *            dann `python3 -m http.server` und http://localhost:8000/mobil-sheet-zurueck-geste.html
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): Tipp öffnet das Sheet und sperrt den Scroll; Browser-Zurück schließt
 *            es, die Seite bleibt, Fokus liegt wieder auf dem Öffner; Esc und der Knopf schließen genauso;
 *            Browser-Vorwärts zeigt es wieder; nach Neuladen mit offenem Sheet ist es wieder offen;
 *            keine Konsolenfehler.
 *
 * Fallstricke:
 *  - `history.back()` wirkt nicht sofort, `popstate` kommt einen Moment später. Deshalb versteckt der
 *    Knopf das Sheet nicht selbst, sonst liefe die Logik zweimal.
 *  - `pushState` löst KEIN `popstate` aus. Nur Zurück/Vorwärts tun das.
 *  - Der Eintrag überlebt ein Neuladen (history.state bleibt). Wer das nicht behandelt, hat danach einen
 *    Zurück-Schritt, der scheinbar nichts tut. Hier wird das Sheet beim Start wieder geöffnet.
 */

interface Entry {
  id: string;
  title: string;
  text: string;
}

export function initSheet(root: HTMLElement, sheet: HTMLElement, entries: Entry[]): void {
  const body = sheet.querySelector<HTMLElement>('.sheet-body')!;
  const back = sheet.querySelector<HTMLButtonElement>('.sheet-back')!;
  let opener: HTMLElement | null = null;

  const show = (id: string): boolean => {
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) return false;

    // Ein Sheet für alle Einträge: nur der Inhalt wird getauscht.
    const title = document.createElement('h2');
    title.id = 'sheet-title';
    title.textContent = entry.title;
    const text = document.createElement('p');
    text.textContent = entry.text;
    body.replaceChildren(title, text);

    sheet.scrollTop = 0; // sonst steht der nächste Eintrag an der Scroll-Position des vorigen
    sheet.hidden = false;
    document.documentElement.classList.add('sheet-open');
    // preventScroll: der Fokus soll nichts verschieben, weder im Sheet noch auf der Seite dahinter.
    back.focus({ preventScroll: true });
    return true;
  };

  const hide = (): void => {
    if (sheet.hidden) return;
    sheet.hidden = true;
    document.documentElement.classList.remove('sheet-open');
    opener?.focus({ preventScroll: true });
    opener = null;
  };

  const sheetIdOf = (state: unknown): string | undefined => (state as { sheet?: string } | null)?.sheet;

  // Zurück-Geste, Zurück-Taste, history.back() und Vorwärts landen alle hier.
  window.addEventListener('popstate', (event) => {
    const id = sheetIdOf(event.state);
    if (!id || !show(id)) hide();
  });

  // Knopf und Esc gehen denselben Weg wie die Geste.
  const close = (): void => {
    if (sheet.hidden) return;
    if (sheetIdOf(history.state)) history.back();
    else hide(); // Sicherheitsnetz, falls der Eintrag fehlt
  };

  root.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-open-entry]');
    if (!button || !show(button.dataset.openEntry!)) return;
    opener = button;
    // Nur EIN Eintrag pro offenem Sheet, egal wie oft der Inhalt wechselt.
    if (!sheetIdOf(history.state)) history.pushState({ sheet: button.dataset.openEntry }, '');
  });
  back.addEventListener('click', close);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  // Neu geladen, während das Sheet offen war: der Eintrag ist noch da, also Sheet wieder zeigen.
  const restored = sheetIdOf(history.state);
  if (restored) show(restored);
}

// ---------- Demo ----------

initSheet(document.getElementById('entries')!, document.querySelector<HTMLElement>('.sheet')!, [
  { id: 'alpha', title: 'Projekt Alpha', text: 'Alles über Alpha. '.repeat(80) },
  { id: 'beta', title: 'Projekt Beta', text: 'Alles über Beta. '.repeat(80) },
  { id: 'gamma', title: 'Projekt Gamma', text: 'Alles über Gamma. '.repeat(80) },
]);
