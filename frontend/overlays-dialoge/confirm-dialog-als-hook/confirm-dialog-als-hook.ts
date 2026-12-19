/*
 * Bestätigungsdialog als Funktion mit Promise (Vanilla, mit <dialog>)
 *
 * Wozu:      `window.confirm()` lässt sich weder gestalten noch mit Details füllen. Ein eigener Dialog
 *            ist aber normalerweise Zustand + Callbacks, verteilt über die Aufrufstelle. Hier bleibt
 *            der Aufruf eine Zeile: `if (!(await confirmDialog({...}))) return`.
 * Ablauf:    1. confirmDialog(options) füllt das eine <dialog>-Element und öffnet es mit showModal().
 *            2. Es gibt ein Promise zurück und merkt sich dessen resolve-Funktion.
 *            3. „Abbrechen“ hat den Fokus. Der Bestätigen-Knopf ist die ersten 900 ms gesperrt:
 *               ein Doppelklick oder eine noch gedrückte Enter-Taste bestätigt nichts.
 *            4. Jeder Weg des Schließens (Knopf, Esc) endet im `close`-Ereignis. Dort wird das Promise
 *               aufgelöst: true nur, wenn returnValue === 'ok'.
 *            5. Kommt eine neue Frage, während eine offen ist, wird die alte mit false beantwortet.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/admin/Confirm.tsx (dort React-Provider + Hook, siehe .tsx)
 * Braucht:   nichts (<dialog> gibt es in allen aktuellen Browsern). Geprüft mit TypeScript 6.
 *            Gehört zu confirm-dialog-als-hook.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 confirm-dialog-als-hook.ts
 *            dann `python3 -m http.server` und http://localhost:8000/confirm-dialog-als-hook.html
 * Geprüft:   ja, am 2026-11-15 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): Dialog öffnet, Fokus auf „Abbrechen“, Bestätigen erst gesperrt und
 *            nach 900 ms frei; Bestätigen löscht die Zeile; Esc löscht nichts (auch direkt nach einem
 *            bestätigten Dialog); eine zweite Frage beantwortet die erste mit false; keine Konsolenfehler.
 *
 * Was <dialog> + showModal() mitbringt (und was man sonst selbst bauen müsste):
 *  - Der Rest der Seite ist nicht bedienbar und nicht per Tab erreichbar (echte Fokus-Falle).
 *  - Esc schließt. Der Dialog liegt in der obersten Ebene, über jedem z-index.
 *  - Beim Schließen geht der Fokus zurück an das Element, das ihn vorher hatte.
 */

export interface ConfirmOptions {
  title: string;
  /** Was genau passiert, als Liste zum Überfliegen. */
  lines?: { label: string; value: string }[];
  /** Ein Satz, was danach nicht mehr geht. */
  warning?: string;
  confirmLabel: string;
  /** danger = rot (löschen, ablehnen); neutral = alles andere. */
  tone?: 'danger' | 'neutral';
}

/** So lange bleibt „Bestätigen“ gesperrt. */
const ARM_MS = 900;

let resolveCurrent: ((ok: boolean) => void) | null = null;
let armTimer = 0;
let wired = false;

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm');
  // Ohne Dialog im Markup lieber mit Bordmitteln fragen als gar nicht fragen.
  if (!dialog) return Promise.resolve(window.confirm(options.title));

  const okButton = dialog.querySelector<HTMLButtonElement>('.confirm-ok')!;

  if (!wired) {
    wired = true;
    // EIN Ausgang für alle Wege: Knopf (form method="dialog"), Esc, dialog.close().
    dialog.addEventListener('close', () => {
      window.clearTimeout(armTimer);
      resolveCurrent?.(dialog.returnValue === 'ok');
      resolveCurrent = null;
    });
  }

  // Eine noch offene Frage gilt als abgelehnt. Sonst hinge deren `await` für immer.
  resolveCurrent?.(false);

  // Inhalt setzen. textContent, nie innerHTML: Titel und Werte enthalten oft Nutzereingaben.
  dialog.querySelector('.confirm-title')!.textContent = options.title;
  const list = dialog.querySelector<HTMLElement>('.confirm-lines')!;
  list.replaceChildren(
    ...(options.lines ?? []).map((line) => {
      const row = document.createElement('div');
      const term = document.createElement('dt');
      const value = document.createElement('dd');
      term.textContent = line.label;
      value.textContent = line.value;
      row.append(term, value);
      return row;
    }),
  );
  list.hidden = !options.lines?.length;
  const warning = dialog.querySelector<HTMLElement>('.confirm-warning')!;
  warning.textContent = options.warning ?? '';
  warning.hidden = !options.warning;
  okButton.textContent = options.confirmLabel;
  dialog.dataset.tone = options.tone ?? 'neutral';

  // Sperre (neu) starten. Auch wenn nur der Inhalt getauscht wird: es ist eine neue Frage.
  okButton.disabled = true;
  window.clearTimeout(armTimer);
  armTimer = window.setTimeout(() => {
    okButton.disabled = false;
  }, ARM_MS);

  // Wichtig: returnValue leeren. Esc ändert ihn nicht; ohne das Zurücksetzen würde ein Esc nach
  // einem früher bestätigten Dialog noch 'ok' vorfinden und als Zustimmung zählen.
  dialog.returnValue = '';
  if (!dialog.open) dialog.showModal(); // showModal() auf einem offenen Dialog wirft eine Ausnahme
  dialog.querySelector<HTMLButtonElement>('.confirm-cancel')!.focus(); // der sichere Knopf hat den Fokus

  return new Promise<boolean>((resolve) => {
    resolveCurrent = resolve;
  });
}

// ---------- Demo: Löschen nur nach Rückfrage ----------

document.getElementById('photos')?.addEventListener('click', async (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-delete]');
  if (!button) return;

  const ok = await confirmDialog({
    title: 'Foto löschen?',
    tone: 'danger',
    confirmLabel: 'Ja, löschen',
    lines: [{ label: 'Foto', value: button.dataset.delete ?? '' }],
    warning: 'Das Foto ist danach weg.',
  });
  if (!ok) return;

  button.closest('li')?.remove();
});
