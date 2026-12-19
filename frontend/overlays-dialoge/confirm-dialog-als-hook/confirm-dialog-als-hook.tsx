/*
 * Bestätigungsdialog als Hook mit Promise: `if (!(await confirm({...}))) return`
 *
 * Wozu:      In React ist ein Dialog normalerweise Zustand in der aufrufenden Komponente (`open`,
 *            `onConfirm`, `onCancel`). Bei zwanzig Stellen mit Rückfrage ist das zwanzigmal derselbe
 *            Zustand. Hier hält EIN Provider den Dialog, und jede Komponente fragt mit einer Zeile.
 * Ablauf:    1. <ConfirmProvider> um die App. Er hält die aktuelle Frage im State und die
 *               resolve-Funktion des Promise in einem Ref.
 *            2. useConfirm() liefert `ask(options)`: neues Promise, resolve merken, Frage setzen.
 *            3. <ConfirmScreen> zeigt die Frage: Fokus auf „Abbrechen“, Bestätigen erst nach 900 ms aktiv.
 *            4. Klick oder Esc ruft finish(ok): Promise auflösen, Frage löschen.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/admin/Confirm.tsx, Nutzung in
 *            frontend/components/shop/admin/ProductImages.tsx
 * Braucht:   react 19 (geprüft mit 19.x); Klassen aus confirm-dialog-als-hook.css.
 * Starten:   <ConfirmProvider><App /></ConfirmProvider>, dann in einer Komponente:
 *              const confirm = useConfirm();
 *              async function remove() {
 *                if (!(await confirm({ title: 'Foto löschen?', confirmLabel: 'Ja, löschen', tone: 'danger' }))) return;
 *                …
 *              }
 *            In Next.js gehört 'use client' in die erste Zeile.
 * Geprüft:   ja, am 2026-11-15: `tsc --noEmit --strict`, mit esbuild gebündelt und mit Playwright 1.63
 *            (headless Chromium, 390x844 und 1280x800) in <StrictMode> geladen: Bestätigen erst gesperrt,
 *            dann true; Esc ergibt false und schließt ein Fenster dahinter NICHT; eine zweite Frage
 *            beantwortet die erste mit false; ohne Provider fragt window.confirm; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Die resolve-Funktion gehört in ein Ref, nicht in den State: sie ändert nichts an der Anzeige,
 *    und eine Funktion im State würde React als Updater-Funktion aufrufen.
 *  - Das hier ist ein <div role="alertdialog">, kein <dialog>: Tab kann aus dem Dialog heraus auf die
 *    Seite dahinter wandern. Wer eine echte Fokus-Falle braucht, nimmt <dialog> + showModal() (siehe .ts).
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  /** Was genau passiert, als Liste zum Überfliegen. */
  lines?: { label: string; value: string }[];
  /** Ein Satz, was danach nicht mehr geht. */
  warning?: string;
  confirmLabel: string;
  tone?: 'danger' | 'neutral';
}

type Ask = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Ask | null>(null);

// Ohne Provider (Komponente wird woanders wiederverwendet, Test ohne Hülle): lieber mit dem
// Browser-Dialog fragen als die gefährliche Aktion ungefragt ausführen.
const fallbackAsk: Ask = async (options) =>
  window.confirm([options.title, ...(options.lines ?? []).map((line) => `${line.label}: ${line.value}`)].join('\n'));

export function useConfirm(): Ask {
  return useContext(ConfirmContext) ?? fallbackAsk;
}

const ARM_MS = 900;

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  // useCallback ohne Abhängigkeiten: `ask` bleibt dieselbe Funktion, Verbraucher rendern nicht neu.
  const ask = useCallback<Ask>(
    (options) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false); // eine noch offene Frage gilt als abgelehnt, sonst hängt ihr await für immer
        resolver.current = resolve;
        setCurrent(options);
      }),
    [],
  );

  const finish = useCallback((ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setCurrent(null);
  }, []);

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {/* key: bei einer neuen Frage wird der Schirm neu gemountet, damit beginnt die 900-ms-Sperre von vorn. */}
      {current && <ConfirmScreen key={current.title + current.confirmLabel} options={current} onDone={finish} />}
    </ConfirmContext.Provider>
  );
}

function ConfirmScreen({ options, onDone }: { options: ConfirmOptions; onDone: (ok: boolean) => void }) {
  const [armed, setArmed] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelButton.current?.focus(); // der sichere Knopf: Enter aus Gewohnheit bricht ab
    const timer = window.setTimeout(() => setArmed(true), ARM_MS);

    // Esc = Abbrechen. In der Capture-Phase (dritter Parameter true) und mit stopPropagation: liegt
    // der Dialog über einem Sheet, das selbst auf Esc hört, geht sonst beides auf einmal zu.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onDone(false);
    };
    window.addEventListener('keydown', onKey, true);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onDone]);

  return (
    <div className="confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" data-tone={options.tone ?? 'neutral'}>
      <div className="confirm-body">
        <h2 id="confirm-title" className="confirm-title">
          {options.title}
        </h2>

        {options.lines && options.lines.length > 0 && (
          <dl className="confirm-lines">
            {options.lines.map((line) => (
              <div key={line.label}>
                <dt>{line.label}</dt>
                <dd>{line.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {options.warning && <p className="confirm-warning">{options.warning}</p>}

        <div className="confirm-actions">
          <button ref={cancelButton} type="button" className="confirm-cancel" onClick={() => onDone(false)}>
            Abbrechen
          </button>
          <button type="button" className="confirm-ok" disabled={!armed} onClick={() => onDone(true)}>
            {options.confirmLabel}
          </button>
        </div>
        <p className="confirm-hint">Esc = Abbrechen</p>
      </div>
    </div>
  );
}
