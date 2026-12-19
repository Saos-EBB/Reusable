/*
 * Eingebettetes Widget in einer scrollenden Seite bekommt Mausrad und Tasten erst nach einem Klick
 *
 * Wozu:      Eine 3D-Ansicht, Karte oder ein Zeichenbrett mitten in einer langen Seite. Würde das Widget
 *            das Mausrad immer fangen (Zoom), bliebe der Besucher beim Durchscrollen darin hängen. Also:
 *            Solange niemand hineingeklickt hat, scrollt das Rad die Seite. Erst nach einem Klick gehört
 *            es dem Widget (Klasse is-engaged, sichtbarer Rahmen). Escape oder Maus-Raus geben es zurück.
 * Ablauf:    1. pointerdown im Widget → engaged.
 *            2. wheel: nicht engaged → nichts tun, die Seite scrollt. Engaged → preventDefault (dafür
 *               passive: false) und stopPropagation (ein Smooth-Scroller wie Lenis hört weiter oben mit).
 *            3. pointerleave nur bei echter Maus und nur, wenn der Zeiger wirklich außerhalb ist: Das
 *               Loslassen einer Pointer Capture (Ziehen im Canvas) schickt ebenfalls ein pointerleave,
 *               obwohl der Zeiger noch drin steht.
 *            4. Tasten nur, solange der Fokus im Widget liegt; Escape gibt Rad und Fokus zurück.
 *               Tab, Strg/Cmd/Alt-Kombinationen und F-Tasten bleiben immer beim Browser; Leertaste und
 *               Enter auf eigenen Knöpfen ebenfalls.
 *            5. Der Tasten-Listener hängt in der Capture-Phase am window, damit er vor Seiten-Shortcuts
 *               (Pfeiltasten scrollen) läuft und sie mit stopPropagation abfangen kann.
 * Herkunft:  eigenes Projekt (privat): pages/labs/adhdLab/demo-renderer.ts (+ demos.css .dxr.is-engaged)
 * Braucht:   nichts. Gehört zu widget-erst-nach-klick-aktiv.html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom widget-erst-nach-klick-aktiv.ts,
 *            dann widget-erst-nach-klick-aktiv.html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): Rad über dem Widget
 *            scrollt vor dem Klick die Seite, danach zoomt es und die Seite steht; Pfeiltasten wirken
 *            nur mit Fokus im Widget und scrollen die Seite nicht; Escape gibt frei; Ziehen mit
 *            Pointer Capture und Loslassen innerhalb hält den Zustand, Maus raus gibt frei.
 */

export interface EngageOptions {
  /** Rad im engagierten Zustand. deltaY > 0 = nach unten/raus. */
  onWheel(e: WheelEvent): void;
  /** Taste mit Fokus im Widget; true = benutzt (dann wird sie der Seite weggenommen). */
  onKey?(e: KeyboardEvent): boolean;
  /** Zustand geändert (z. B. für einen Hinweis "Klicken zum Bedienen"). */
  onChange?(engaged: boolean): void;
}

export function engageOnClick(host: HTMLElement, o: EngageOptions): { release(): void; destroy(): void } {
  const engaged = () => host.classList.contains("is-engaged");
  const engage = (on: boolean) => {
    if (on === engaged()) return;
    host.classList.toggle("is-engaged", on);
    o.onChange?.(on);
  };

  const onDown = () => engage(true);
  const onLeave = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return; // Touch: Finger weg heißt nicht "will nicht mehr"
    const r = host.getBoundingClientRect();
    const inside = e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom;
    if (!inside) engage(false);
  };
  const onWheel = (e: WheelEvent) => {
    if (!engaged()) return; // die Seite scrollt weiter
    e.preventDefault();
    e.stopPropagation();
    o.onWheel(e);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!host.contains(document.activeElement)) return;
    if (e.key === "Escape") {
      engage(false);
      (document.activeElement as HTMLElement | null)?.blur();
      return;
    }
    if (e.key === "Tab" || e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key)) return;
    const onControl = (e.target as HTMLElement).matches?.("button, input, select, textarea");
    if (onControl && (e.key === " " || e.key === "Enter")) return;
    if (o.onKey?.(e)) {
      engage(true); // per Tastatur bedient = auch engaged
      e.preventDefault();
      e.stopPropagation();
    }
  };
  // Rechtsklick-Menü stört beim Ziehen mit der rechten Taste, aber nur, wenn das Widget dran ist.
  const onMenu = (e: Event) => { if (engaged()) e.preventDefault(); };

  host.addEventListener("pointerdown", onDown);
  host.addEventListener("pointerleave", onLeave);
  host.addEventListener("wheel", onWheel, { passive: false });
  host.addEventListener("contextmenu", onMenu);
  window.addEventListener("keydown", onKey, true);

  return {
    release: () => engage(false),
    destroy() {
      host.removeEventListener("pointerdown", onDown);
      host.removeEventListener("pointerleave", onLeave);
      host.removeEventListener("wheel", onWheel);
      host.removeEventListener("contextmenu", onMenu);
      window.removeEventListener("keydown", onKey, true);
    },
  };
}
