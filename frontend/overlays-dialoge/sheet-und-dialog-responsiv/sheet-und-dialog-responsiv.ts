/*
 * Dialog, der am Handy von unten kommt und am Desktop Seitenpanel bzw. Karte ist (Vanilla, mit <dialog>)
 *
 * Wozu:      Ein Dialog-Baustein für Formulare und Hinweise, der sich an die Bildschirmbreite anpasst.
 *            Die Form macht allein das CSS; das Skript kümmert sich nur um Öffnen, Schließen, Fokus
 *            und die Scroll-Sperre der Seite dahinter.
 * Ablauf:    1. wireSheets(): ein Klick-Listener für alle Öffner (`data-open-sheet`).
 *            2. openSheet(): Scroll der Seite sperren, `showModal()`, erstes Feld fokussieren.
 *            3. Klick auf den Hintergrund oder auf `data-close` ruft `dialog.close()`. Esc schließt von selbst.
 *            4. Jeder Weg endet im `close`-Ereignis: dort wird die Scroll-Sperre zurückgenommen.
 * Herkunft:  YourBrand: frontend/components/shop/admin/Sheet.tsx, frontend/components/admin/shared/ModalOverlay.tsx;
 *            eigenes Projekt (privat): frontend/src/components/Dialog.tsx
 * Braucht:   nichts. Geprüft mit TypeScript 6. Gehört zu sheet-und-dialog-responsiv.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 sheet-und-dialog-responsiv.ts
 *            dann `python3 -m http.server` und http://localhost:8000/sheet-und-dialog-responsiv.html
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): am Handy unten angedockt, volle Breite, höchstens 92 % hoch, Kopf und
 *            Fuß sichtbar, Inhalt scrollt; am Desktop rechtes Panel in voller Höhe bzw. zentrierte Karte;
 *            Fokus im ersten Feld bzw. auf `data-autofocus`; Tab erreicht nichts auf der Seite dahinter; Esc, Hintergrund-Klick
 *            und `data-close` schließen; Scroll-Sperre danach wieder aufgehoben, Fokus am Öffner;
 *            keine Konsolenfehler.
 *
 * Was <dialog> + showModal() mitbringt: Fokus-Falle (die Seite dahinter ist per Tab nicht erreichbar), Esc schließt, Fokus geht
 * beim Schließen an den Öffner zurück, der Dialog liegt über jedem z-index. Den Originalen (ein <div>
 * mit role="dialog") fehlte die Fokus-Falle.
 *
 * Fallstricke:
 *  - showModal() sperrt den Scroll der Seite NICHT. Das muss man selbst tun, und dabei den alten Wert
 *    von `body.style.overflow` merken statt blind auf '' zu setzen (ein äußerer Dialog hat ihn evtl. gesetzt).
 *  - Hintergrund-Klick: Ein Klick auf ::backdrop meldet den Dialog selbst als Ziel. Das stimmt nur,
 *    wenn der Dialog kein Padding hat (siehe CSS), sonst schließt auch ein Klick auf den Innenrand.
 *  - Wer im Feld Text markiert und die Maus außerhalb loslässt, erzeugt ebenfalls einen Klick mit dem
 *    Dialog als Ziel. Stört das, zusätzlich merken, wo `pointerdown` begann.
 */

export function openSheet(dialog: HTMLDialogElement): void {
  if (dialog.open) return; // showModal() auf einem offenen Dialog wirft eine Ausnahme

  const previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  dialog.addEventListener(
    'close',
    () => {
      document.body.style.overflow = previousOverflow;
    },
    { once: true },
  );

  dialog.showModal();
  // showModal() fokussiert das erste fokussierbare Element, hier das ✕ im Kopf. Bei einem Formular
  // soll man aber sofort tippen können.
  dialog.querySelector<HTMLElement>('input, textarea, select, [data-autofocus]')?.focus();
}

export function wireSheets(root: Document | HTMLElement = document): void {
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;

    const opener = target.closest<HTMLElement>('[data-open-sheet]');
    if (opener) {
      const dialog = document.getElementById(opener.dataset.openSheet!);
      if (dialog instanceof HTMLDialogElement) openSheet(dialog);
      return;
    }

    const dialog = target.closest<HTMLDialogElement>('dialog.sheet');
    if (dialog && (target === dialog || target.closest('[data-close]'))) dialog.close();
  });
}

// ---------- Demo ----------

wireSheets();
