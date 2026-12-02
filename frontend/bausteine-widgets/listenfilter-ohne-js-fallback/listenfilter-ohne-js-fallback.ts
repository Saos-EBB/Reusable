/*
 * Listenfilter mit Rückfall ohne JS: Kategorie, Merkmale, "ohne Allergene" (fehlende Angabe fällt weg)
 *
 * Wozu:      Eine lange, gruppierte Liste (Speisekarte, Produktliste, Kursangebot) soll sich filtern
 *            lassen, ohne Framework und ohne dass sie ohne JS kaputt ist. Der Build schreibt die Liste
 *            fertig ins HTML, dazu Sprungmarken zu den Kategorien. Der Filter liegt mit `hidden` im HTML
 *            und erscheint erst mit JS; dann verschwinden die Sprungmarken.
 *            Ausschluss-Filter ("ohne Nüsse") sind heikel: Ein Eintrag ohne Allergen-Angabe ist nicht
 *            "allergenfrei", sondern UNBEKANNT. Er fällt beim Ausschluss-Filter weg (der sichere Fall),
 *            und die Oberfläche sagt das dazu.
 * Ablauf:    1. Jeder Eintrag trägt seine Daten als data-Attribute (JSON): data-tags immer, data-allergens
 *               nur, wenn die Angabe existiert. Kein Attribut = unbekannt.
 *            2. Kategorie: genau eine (oder alle). Merkmale: ALLE gewählten müssen passen (UND).
 *               Ohne-Allergene: kein gewähltes darf vorkommen, und die Angabe muss existieren.
 *            3. Eine Kategorie ohne sichtbare Einträge wird ganz versteckt; ist alles leer, erscheint
 *               ein Hinweis. Der Zähler ("4 von 12 Gerichten") steht in einem role="status".
 *            4. Knöpfe mit aria-pressed statt Checkboxen; ein Listener am Panel für alle (Delegation).
 * Herkunft:  myWebLib: skeletons/s2-product/web/src/menu.ts und render.ts (menuFilter, section)
 * Braucht:   nichts. Gehört zu listenfilter-ohne-js-fallback.html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable listenfilter-ohne-js-fallback.ts,
 *            dann listenfilter-ohne-js-fallback.html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): ohne JS Sprungmarken
 *            sichtbar und Filter versteckt; mit JS umgekehrt; Kategorie, zwei Merkmale (UND) und
 *            "ohne Gluten" filtern richtig, der Eintrag ohne Allergen-Angabe fällt beim Allergen-Filter
 *            weg, leere Kategorien verschwinden, Leer-Hinweis und Zähler stimmen, Zurücksetzen zeigt alles.
 */

const readList = (el: HTMLElement, key: string): string[] | null => {
  const raw = el.dataset[key];
  return raw ? (JSON.parse(raw) as string[]) : null;
};

export function initListFilter(list: HTMLElement, noun: [one: string, many: string, manyDative: string]): void {
  const panel = list.querySelector<HTMLElement>("[data-filter]");
  if (!panel) return;
  panel.hidden = false;
  // Mit Kategorie-Filter braucht es die Sprungmarken (Rückfall ohne JS) nicht mehr.
  const jump = list.querySelector<HTMLElement>("[data-jump]");
  if (jump && panel.querySelector("[data-cat]")) jump.hidden = true;

  const groups = [...list.querySelectorAll<HTMLElement>("[data-group]")];
  const total = list.querySelectorAll("[data-group] li").length;
  const count = panel.querySelector<HTMLElement>("[data-count]")!;
  const reset = panel.querySelector<HTMLButtonElement>("[data-reset]")!;
  const empty = list.querySelector<HTMLElement>("[data-empty]")!;
  let cat = "";
  const tags = new Set<string>();
  const without = new Set<string>();

  function apply() {
    let n = 0;
    for (const g of groups) {
      let shown = 0;
      g.querySelectorAll<HTMLElement>("li").forEach((li) => {
        const t = readList(li, "tags") ?? [];
        const al = readList(li, "allergens"); // null = keine Angabe = unbekannt
        const ok =
          (!cat || g.dataset.group === cat) &&
          [...tags].every((x) => t.includes(x)) &&
          (!without.size || (al !== null && !al.some((a) => without.has(a))));
        li.hidden = !ok;
        if (ok) shown++;
      });
      g.hidden = !shown;
      n += shown;
    }
    const active = !!cat || tags.size > 0 || without.size > 0;
    const [one, many, manyDative] = noun;
    count.textContent = active ? `${n} von ${total} ${total === 1 ? one : manyDative}` : `${total} ${total === 1 ? one : many}`;
    reset.hidden = !active;
    empty.hidden = n > 0;
  }

  panel.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!b) return;
    if (b.dataset.cat !== undefined) {
      cat = b.dataset.cat;
      panel.querySelectorAll<HTMLButtonElement>("[data-cat]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    } else if (b.dataset.tag !== undefined || b.dataset.allergen !== undefined) {
      const set = b.dataset.tag !== undefined ? tags : without;
      const v = (b.dataset.tag ?? b.dataset.allergen)!;
      const on = !set.has(v);
      if (on) set.add(v);
      else set.delete(v);
      b.setAttribute("aria-pressed", String(on));
    } else if (b === reset) {
      cat = "";
      tags.clear();
      without.clear();
      panel.querySelectorAll<HTMLButtonElement>("[aria-pressed]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.cat === "")));
    } else return;
    apply();
  });
  apply();
}
