/*
 * Info-Karte mit drei Zuständen: Tooltip (Hover/Fokus), angepinnter Dialog (Klick), Sprechblase (Touch)
 *
 * Wozu:      Knoten in einem Diagramm, Punkte auf einer Karte, Einträge einer Zeitleiste sollen beim
 *            Überfahren kurz Infos zeigen; manchmal stehen in der Karte aber auch Knöpfe oder Links.
 *            Ein Tooltip darf laut ARIA nur beschreiben und keine Tab-Ziele enthalten. Deshalb EINE
 *            Karte in drei Formen mit jeweils passender Rolle:
 *              - "tip":    Geräte mit Hover. Erscheint bei Hover/Fokus neben dem Knoten, role="tooltip",
 *                          der Knoten zeigt per aria-describedby darauf. Knöpfe nur für die Maus (tabindex -1).
 *              - "pinned": Klick/Enter auf den Knoten. Dieselbe Karte, aber nicht-modaler role="dialog"
 *                          mit Schließen-Knopf; Fokus wandert hinein, Escape gibt ihn zurück.
 *              - "bubble": Geräte ohne Hover. Antippen öffnet sie unter (am unteren Rand: über) dem Knoten,
 *                          ein Pfeil zeigt auf seine Mitte, auch wenn die Blase seitlich verrutscht ist.
 * Ablauf:    1. place(): Tip rechts neben dem Knoten, am rechten Rand links davon; Blase darunter, am
 *               unteren Rand darüber. Danach in den Viewport zurückgeschoben (nie außerhalb).
 *            2. Der Pfeil der Blase sitzt per --arrow-x über der Knotenmitte (auf 14 px Rand begrenzt).
 *            3. Der Tip schließt 250 ms nach dem Verlassen von Knoten UND Karte (die Maus darf die
 *               Lücke überqueren). Beobachtet wird pointerover am Dokument, nicht pointerout am Knoten.
 *            4. Escape schließt und fokussiert den Knoten, wenn der Fokus in Karte oder Knoten war;
 *               pointerdown woanders schließt; ein Wechsel Hover ↔ Touch schließt ebenfalls.
 * Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/card.ts, render.ts (Ereignisse), journey-tree.css (.jcard)
 * Braucht:   nichts. Gehört zu info-karte-tooltip-dialog-sprechblase.css und .html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable info-karte-tooltip-dialog-sprechblase.ts,
 *            dann die .html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): Hover zeigt den Tip
 *            mit role=tooltip und aria-describedby, Knoten am rechten Rand → Tip links daneben und im
 *            Bild; Klick pinnt (role=dialog, Fokus auf dem ersten Knopf per Tastatur), Escape gibt den
 *            Fokus an den Knoten zurück, ohne den Tip neu zu öffnen; Aktion per Maus läuft; mit dem
 *            Playwright-Gerät "iPhone 13" (kein Hover) öffnet Antippen die Blase unter dem Knoten,
 *            am unteren Rand darüber (is-flipped).
 */

export type CardMode = "tip" | "pinned" | "bubble";

export interface CardContent {
  title: string;
  text: string;
  /** optionale Aktionen (Knöpfe in der Karte) */
  actions?: { label: string; run: () => void }[];
}

const MARGIN = 8; // Mindestabstand zum Viewport-Rand
const GAP = 10; // Abstand zum Knoten
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function initInfoCards(root: HTMLElement, contentOf: (node: HTMLElement) => CardContent | null): void {
  const HOVER = matchMedia("(hover: hover)");
  // Die Karte hängt im Container (position: relative): Sie scrollt mit der Seite mit.
  const card = document.createElement("div");
  card.id = `info-card-${Math.random().toString(36).slice(2, 8)}`;
  card.className = "icard";
  card.hidden = true;
  root.append(card);

  let owner: HTMLElement | null = null;
  let mode: CardMode = "tip";
  let actions: CardContent["actions"] = [];
  let closeTimer = 0;
  // Fokus zurück auf den Knoten nach dem Schließen: Das focusin soll den Tip nicht sofort wieder öffnen.
  let quiet = false;
  const focusNode = (node: HTMLElement) => { quiet = true; node.focus(); quiet = false; };

  const nodeOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("[data-info]") : null);
  const focusables = () => [...card.querySelectorAll<HTMLElement>("button")];
  const cancelClose = () => { clearTimeout(closeTimer); closeTimer = 0; };

  function close() {
    cancelClose();
    owner?.removeAttribute("aria-describedby");
    owner?.setAttribute("aria-expanded", "false");
    owner = null;
    card.hidden = true;
    card.innerHTML = "";
  }
  const closeSoon = () => {
    if (!owner || mode !== "tip") return;
    cancelClose();
    closeTimer = window.setTimeout(close, 250);
  };

  function place(node: HTMLElement) {
    const a = node.getBoundingClientRect();
    const host = root.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = innerHeight;
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    let left: number;
    let top: number;
    let flipped = false;
    if (mode === "bubble") {
      left = a.left + a.width / 2 - w / 2;
      top = a.bottom + GAP;
      // Unten kein Platz, oben schon: über den Knoten klappen.
      if (top + h > vh - MARGIN && a.top - GAP - h >= MARGIN) { top = a.top - GAP - h; flipped = true; }
    } else {
      left = a.right + GAP;
      if (left + w > vw - MARGIN) { left = a.left - GAP - w; flipped = true; }
      top = a.top + a.height / 2 - h / 2;
      top = Math.max(MARGIN, Math.min(top, vh - MARGIN - h));
    }
    left = Math.max(MARGIN, Math.min(left, vw - MARGIN - w));
    card.classList.toggle("is-flipped", flipped);
    // Der Pfeil zeigt auf die Knotenmitte, egal wohin die Blase gerutscht ist.
    card.style.setProperty("--arrow-x", `${Math.max(14, Math.min(w - 14, a.left + a.width / 2 - left))}px`);
    // Bildschirmkoordinaten → Koordinaten im Container
    card.style.left = `${left - host.left}px`;
    card.style.top = `${top - host.top}px`;
  }

  function open(node: HTMLElement, m: CardMode): boolean {
    const c = contentOf(node);
    if (!c) { close(); return false; }
    cancelClose();
    if (owner && owner !== node) { owner.removeAttribute("aria-describedby"); owner.setAttribute("aria-expanded", "false"); }
    owner = node;
    mode = m;
    actions = c.actions ?? [];
    const tab = m === "tip" ? ' tabindex="-1"' : ""; // ein Tooltip hält keine Tab-Ziele
    card.className = `icard icard--${m}`;
    card.innerHTML =
      (m === "tip" ? "" : `<button type="button" class="icard-close" data-act="close" aria-label="Schließen">×</button>`) +
      `<p class="icard-title">${esc(c.title)}</p><p>${esc(c.text)}</p>` +
      (actions.length ? `<p class="icard-actions">${actions.map((x, i) => `<button type="button" data-act="${i}"${tab}>${esc(x.label)}</button>`).join("")}</p>` : "");
    if (m === "tip") {
      card.setAttribute("role", "tooltip");
      card.removeAttribute("aria-label");
      node.setAttribute("aria-describedby", card.id);
    } else {
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-label", c.title);
      node.removeAttribute("aria-describedby");
      node.setAttribute("aria-expanded", "true");
    }
    card.hidden = false;
    place(node); // erst sichtbar, dann messen (offsetWidth ist bei hidden 0)
    return true;
  }

  // Klick/Tap oder Enter/Leertaste (bei einem <button> kommt beides als click; detail 0 = Tastatur)
  root.addEventListener("click", (e) => {
    const node = nodeOf(e.target);
    if (!node || card.contains(node)) return;
    const keyboard = e.detail === 0;
    const m: CardMode = HOVER.matches ? "pinned" : "bubble";
    if (owner === node && mode === m) return close();
    if (open(node, m) && keyboard) focusables().find((b) => b.dataset.act !== "close")?.focus();
  });

  // Hover: Tip, solange der Zeiger auf Knoten oder Karte ist
  root.addEventListener("pointerover", (e) => {
    const node = nodeOf(e.target);
    if (!node || !HOVER.matches || e.pointerType === "touch") return;
    cancelClose();
    if (owner && mode !== "tip") return; // eine angepinnte Karte bleibt
    if (owner !== node) open(node, "tip");
  });
  document.addEventListener("pointerover", (e) => {
    if (!owner || mode !== "tip" || e.pointerType === "touch") return;
    if (card.contains(e.target as Node) || owner.contains(e.target as Node)) return cancelClose();
    if (!owner.matches(":focus-visible")) closeSoon(); // ein per Tastatur geöffneter Tip ignoriert die Maus
  });

  // Fokus: derselbe Tip für die Tastatur
  root.addEventListener("focusin", (e) => {
    const node = nodeOf(e.target);
    if (!node || !HOVER.matches || quiet || (owner === node && mode !== "tip")) return;
    open(node, "tip");
  });
  root.addEventListener("focusout", (e) => {
    if (!owner) return;
    const on = (x: EventTarget | null) => x instanceof Node && (card.contains(x) || !!owner?.contains(x));
    if (!on(e.target) || on(e.relatedTarget)) return;
    if (mode === "tip") closeSoon();
    else if (e.relatedTarget) close();
  });

  card.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (!act || !owner) return;
    const node = owner;
    const fromKeyboard = card.contains(document.activeElement);
    if (act !== "close") actions?.[Number(act)]?.run();
    close();
    if (fromKeyboard) focusNode(node);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !owner) return;
    const node = owner;
    const inside = card.contains(document.activeElement) || node.contains(document.activeElement);
    close();
    if (inside) focusNode(node);
  });
  document.addEventListener("pointerdown", (e) => {
    if (owner && !card.contains(e.target as Node) && !nodeOf(e.target)) close();
  });
  // Tablet bekommt eine Maus (oder umgekehrt): vom geschlossenen Zustand neu anfangen.
  HOVER.addEventListener("change", close);
  // Beim Scrollen/Resize mitführen statt an alter Stelle stehen zu lassen.
  addEventListener("resize", () => { if (owner) place(owner); });
}
