/*
 * „Mail kopieren“-Button mit Rückmeldung (TypeScript, als Modul)
 *
 * Wozu:      Ein Button legt einen Text (hier die Mailadresse) in die Zwischenablage und bestätigt das
 *            kurz über seine Beschriftung. Fassung als wiederverwendbare, typisierte Funktion.
 * Ablauf:    1. bindCopyButton(button, getText, options) merkt sich die Ausgangsbeschriftung.
 *            2. Klick: copyText() versucht navigator.clipboard.writeText und meldet true/false zurück.
 *            3. Je nach Ergebnis zeigt der Button „Kopiert“ oder ruft onFail (z. B. Text markieren).
 *            4. Nach `resetMs` steht wieder die Ausgangsbeschriftung da. Rückgabe: Funktion zum Abhängen.
 * Herkunft:  eigenes Projekt (privat): src/ui.ts; eigenes Projekt (privat): js/main.js
 * Braucht:   TypeScript 6 zum Übersetzen, sonst nichts.
 * Starten:   npx tsc --target es2022 --module es2022 --outDir build mail-kopieren-button.ts
 *            (--outDir, weil im selben Ordner schon die handgeschriebene mail-kopieren-button.js liegt
 *            und sonst überschrieben würde), dann im HTML:
 *            <script type="module" src="build/mail-kopieren-button.js"></script>
 *            Markup: <span id="mail">name@example.com</span> <button id="copy">Adresse kopieren</button>
 * Geprüft:   ja, am 2026-11-15: tsc --noEmit --strict; übersetzt und mit Playwright 1.63 (headless
 *            Chromium) über http://localhost geladen: Kopieren, Rückmeldung, Zurücksetzen, Fehlerpfad.
 */

export interface CopyButtonOptions {
  copiedLabel?: string;
  failedLabel?: string;
  resetMs?: number;
  /** Wird gerufen, wenn das Kopieren nicht ging, z. B. um den Text zum händischen Kopieren zu markieren. */
  onFail?: () => void;
}

/**
 * Kopiert Text; löst nie eine Ausnahme aus, sondern meldet den Erfolg als boolean.
 * Die Clipboard-API fehlt ohne https/localhost ganz und kann die Anfrage ablehnen
 * (Berechtigung, eingebettete Seite, keine Nutzergeste).
 */
export async function copyText(text: string): Promise<boolean> {
  // Optionales Chaining, weil `navigator.clipboard` in unsicherem Kontext zur Laufzeit undefined ist,
  // auch wenn die DOM-Typen es als immer vorhanden ausweisen.
  const clipboard: Clipboard | undefined = navigator.clipboard;
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function bindCopyButton(
  button: HTMLButtonElement,
  getText: () => string,
  options: CopyButtonOptions = {},
): () => void {
  const { copiedLabel = 'Kopiert', failedLabel = 'Markiert, Strg+C', resetMs = 2000, onFail } = options;
  // Einmal beim Binden merken: im Klick gelesen, wäre es beim Doppelklick schon „Kopiert“.
  const defaultLabel = button.textContent ?? '';
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  const onClick = async (): Promise<void> => {
    // copyText wird ohne vorheriges await aufgerufen: die Nutzergeste gilt nur für den
    // synchronen Teil des Handlers.
    const ok = await copyText(getText());
    if (!ok) onFail?.();
    button.textContent = ok ? copiedLabel : failedLabel;
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      button.textContent = defaultLabel;
    }, resetMs);
  };

  button.addEventListener('click', onClick);
  return () => {
    clearTimeout(resetTimer);
    button.textContent = defaultLabel;
    button.removeEventListener('click', onClick);
  };
}

/** Markiert den Inhalt eines Elements, damit Strg+C ihn nimmt (Rückfall ohne Clipboard-API). */
export function selectContents(element: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

// Demo-Verdrahtung: läuft nur, wenn die Seite die beiden Elemente hat.
const button = document.querySelector<HTMLButtonElement>('#copy');
const mail = document.querySelector<HTMLElement>('#mail');
if (button && mail) {
  bindCopyButton(button, () => mail.textContent?.trim() ?? '', { onFail: () => selectContents(mail) });
}
