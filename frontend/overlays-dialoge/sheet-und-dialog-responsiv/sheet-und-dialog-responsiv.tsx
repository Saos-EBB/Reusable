/*
 * Dialog, der am Handy von unten kommt und am Desktop Seitenpanel bzw. Karte ist (React)
 *
 * Wozu:      Eine <Sheet>-Komponente für alle Formulare und Hinweise: am Handy Bottom-Sheet, am Desktop
 *            rechtes Panel oder zentrierte Karte. Die Form kommt aus dem CSS, nicht aus JavaScript.
 * Ablauf:    1. Die Eltern-Komponente rendert <Sheet> nur, solange es offen ist: {open && <Sheet …/>}.
 *            2. Beim Mounten: Scroll der Seite sperren, Öffner merken, `showModal()`, erstes Feld fokussieren.
 *            3. Esc (`cancel`-Ereignis), Klick auf den Hintergrund und das ✕ rufen `onClose`.
 *            4. Beim Unmounten: Dialog schließen, Scroll-Sperre zurücknehmen, Fokus an den Öffner.
 * Herkunft:  YourBrand: frontend/components/shop/admin/Sheet.tsx, frontend/components/admin/shared/ModalOverlay.tsx,
 *            frontend/components/nav/HiddenShortcut.tsx (Portal-Variante); eigenes Projekt (privat): frontend/src/components/Dialog.tsx
 * Braucht:   react 19 (geprüft mit 19.x); Klassen aus sheet-und-dialog-responsiv.css.
 * Starten:   In ein React-Projekt legen:
 *              const [open, setOpen] = useState(false);
 *              {open && <Sheet title="Produkt bearbeiten" onClose={() => setOpen(false)} footer={<button>Speichern</button>}>…</Sheet>}
 *            In Next.js gehört 'use client' in die erste Zeile.
 * Geprüft:   ja, am 2026-11-16: `tsc --noEmit --strict`, mit esbuild gebündelt und mit Playwright 1.63
 *            (headless Chromium, 390x844 und 1280x800) in <StrictMode> geladen: Sheet bleibt offen (kein
 *            Zuklappen durch den doppelten Effekt-Lauf), Fokus im ersten Feld und bleibt dort, wenn die
 *            Eltern neu rendern; Esc, Hintergrund und ✕ rufen onClose genau einmal; danach Scroll-Sperre
 *            weg und Fokus am Öffner; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - `onClose` kommt meist als neue Inline-Funktion bei jedem Render. Stünde es in den Abhängigkeiten
 *    des Effekts, liefe der bei jedem Tastendruck im Formular neu und der Fokus spränge ins erste Feld
 *    zurück. Darum liegt es in einem Ref, und der Effekt läuft nur einmal.
 *  - Esc: `cancel` abfangen und `preventDefault()`. Sonst schließt der Browser den Dialog selbst, React
 *    weiß nichts davon und der Zustand `open` der Eltern bleibt true.
 *  - Nicht auf das `close`-Ereignis hören: es kommt auch nach dem `close()` im Aufräumen, und im
 *    StrictMode (Effekt läuft zweimal) würde das Sheet sich sofort selbst schließen.
 *  - <dialog> + showModal() liegt in der obersten Ebene des Browsers. Ein Portal (`createPortal`) oder
 *    ein hoher z-index, wie beim <div>-Dialog nötig, entfällt.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';

interface SheetProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Bleibt unten stehen, während der Inhalt scrollt. */
  footer?: ReactNode;
  /** Form am Desktop. Am Handy sind beide ein Bottom-Sheet. */
  variant?: 'panel' | 'card';
}

export function Sheet({ title, onClose, children, footer, variant = 'panel' }: SheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // Immer die neueste onClose-Funktion, ohne den Effekt unten neu auszulösen.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // showModal() sperrt den Seiten-Scroll nicht

    element.showModal();
    element.querySelector<HTMLElement>('input, textarea, select, [data-autofocus]')?.focus();

    return () => {
      element.close();
      document.body.style.overflow = previousOverflow;
      // Beim Unmounten ist der Dialog schon aus dem DOM; der Browser gibt den Fokus dann nicht selbst zurück.
      opener?.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={variant === 'card' ? 'sheet sheet--card' : 'sheet'}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close.current();
      }}
      // Klick auf ::backdrop meldet den Dialog selbst als Ziel (Dialog hat kein Padding, siehe CSS).
      onClick={(event) => {
        if (event.target === event.currentTarget) close.current();
      }}
    >
      <header className="sheet-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" aria-label="Schließen" onClick={() => close.current()}>
          ✕
        </button>
      </header>
      <div className="sheet-content">{children}</div>
      {footer && <footer className="sheet-foot">{footer}</footer>}
    </dialog>
  );
}
