/*
 * Galerie: Tabs plus scroll-snap-Spur, Zurück/Weiter, Zähler, Bilder je Tab erst beim Öffnen
 *
 * Wozu:      Mehrere Bildreihen (z. B. "Desktop", "Mobil", "Menü") hinter Tabs, jede eine waagerechte
 *            Spur, die per scroll-snap einrastet (am Handy: wischen). Das Markup ist statisch: Ohne JS
 *            ist die erste Reihe sichtbar und seitlich scrollbar, Tabs und Knöpfe bleiben versteckt.
 *            Das Skript ergänzt nur Tabs, Knöpfe und den Zähler "3 / 9".
 * Ablauf:    1. Tabs nach dem ARIA-Muster: role=tablist/tab/tabpanel, Roving tabindex (nur der aktive
 *               Tab ist Tab-Ziel), Pfeil links/rechts mit Umlauf, Home/End.
 *            2. Bilder eines geschlossenen Tabs tragen data-src statt src; beim ersten Öffnen wird
 *               umgesetzt. So lädt die Seite nicht alle Bilder aller Tabs auf einmal.
 *            3. Aktuelles Bild = das, dessen linke Kante der Spur-Kante am nächsten ist; ganz am Ende
 *               das letzte (das letzte Bild kann nie links anliegen, wenn mehrere sichtbar sind).
 *            4. Zurück/Weiter scrollen per scrollTo zum Nachbarbild; ein zweiter Druck während des
 *               Gleitens zählt vom Ziel aus weiter, nicht von der halben Position.
 *            5. Pfeiltasten in der fokussierten Spur springen ein Bild statt ein paar Pixel.
 *            6. prefers-reduced-motion: springen statt gleiten.
 * Herkunft:  eigenes Projekt (privat): pages/me/gallery.ts (+ sections.css .gal)
 * Braucht:   nichts. Gehört zu galerie-tabs-scroll-snap.css und .html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable galerie-tabs-scroll-snap.ts,
 *            dann die .html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): ohne JS nur die erste
 *            Reihe sichtbar, Tabs versteckt; mit JS Zähler "1 / 4", Weiter zweimal schnell → "3 / 4",
 *            Pfeiltaste in der Spur, Zurück deaktiviert am Anfang; Bilder des zweiten Tabs haben vor dem
 *            Öffnen kein src, danach schon; Tab-Tastatur (Pfeil, End, Home) mit Roving tabindex.
 */

const still = matchMedia("(prefers-reduced-motion: reduce)");

export function mountGalleries(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-gallery]").forEach(mountGallery);
}

function mountGallery(gal: HTMLElement): void {
  const tabs = [...gal.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const views = [...gal.querySelectorAll<HTMLElement>(".gal-view")];
  const nav = gal.querySelector<HTMLElement>(".gal-nav");
  const prev = gal.querySelector<HTMLButtonElement>(".gal-prev");
  const next = gal.querySelector<HTMLButtonElement>(".gal-next");
  const count = gal.querySelector<HTMLElement>(".gal-count");
  let view = views.find((v) => !v.hidden) ?? views[0];
  if (!view) return;

  const track = () => view.querySelector<HTMLElement>(".gal-track")!;
  const slides = () => [...track().children] as HTMLElement[];

  // offsetLeft der Bilder zählt ab der Spur, weil sie position: relative hat (CSS).
  const current = () => {
    const t = track();
    const all = slides();
    if (t.scrollLeft >= t.scrollWidth - t.clientWidth - 2) return all.length - 1;
    let best = 0;
    all.forEach((s, i) => {
      if (Math.abs(s.offsetLeft - t.scrollLeft) < Math.abs(all[best].offsetLeft - t.scrollLeft)) best = i;
    });
    return best;
  };

  const update = () => {
    const n = slides().length;
    const i = current();
    if (count) count.textContent = `${i + 1} / ${n}`;
    if (prev) prev.disabled = i <= 0;
    if (next) next.disabled = i >= n - 1;
  };

  // Wohin ein Gleiten gerade läuft: Ein zweiter Druck geht von dort weiter.
  let target = -1;
  let settle = 0;
  const go = (i: number) => {
    const all = slides();
    target = Math.max(0, Math.min(all.length - 1, i));
    track().scrollTo({ left: all[target].offsetLeft, behavior: still.matches ? "auto" : "smooth" });
    clearTimeout(settle);
    settle = window.setTimeout(() => { target = -1; }, 700);
  };
  const step = (d: number) => go((target >= 0 ? target : current()) + d);

  // Zähler höchstens einmal pro Frame neu setzen (scroll feuert sehr oft).
  let raf = 0;
  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; update(); });
  };
  views.forEach((v) => {
    const t = v.querySelector<HTMLElement>(".gal-track")!;
    t.addEventListener("scroll", onScroll, { passive: true });
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      step(e.key === "ArrowRight" ? 1 : -1);
    });
  });
  prev?.addEventListener("click", () => step(-1));
  next?.addEventListener("click", () => step(1));

  const open = (i: number, focus = false) => {
    tabs.forEach((tab, j) => {
      const on = j === i;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1; // Roving tabindex: Tab springt zum aktiven Tab, Pfeile wechseln
      const panel = document.getElementById(tab.getAttribute("aria-controls")!);
      if (!panel) return;
      panel.hidden = !on;
      if (on) {
        view = panel;
        target = -1;
        panel.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((img) => {
          img.src = img.dataset.src!;
          img.removeAttribute("data-src");
        });
      }
    });
    if (focus) tabs[i].focus();
    update();
  };

  tabs.forEach((tab, i) => tab.addEventListener("click", () => open(i)));
  gal.querySelector('[role="tablist"]')?.addEventListener("keydown", (e) => {
    const k = (e as KeyboardEvent).key;
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const to = k === "ArrowRight" ? (i + 1) % tabs.length
      : k === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length
      : k === "Home" ? 0 : k === "End" ? tabs.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    open(to, true); // automatische Aktivierung: Pfeil wählt den Tab sofort
  });

  // Erst jetzt sichtbar: Ohne JS gäbe es Tabs, die nichts tun.
  gal.querySelector<HTMLElement>(".gal-tabs")?.removeAttribute("hidden");
  nav?.removeAttribute("hidden");
  gal.classList.add("has-js");
  update();
}
