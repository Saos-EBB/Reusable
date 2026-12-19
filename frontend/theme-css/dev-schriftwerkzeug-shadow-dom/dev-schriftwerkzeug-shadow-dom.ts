/*
 * Dev-Schriftwerkzeug im Shadow DOM: Schriftrollen tauschen, Element anklicken, CSS kopieren
 *
 * Wozu:      Beim Gestalten Schriften auf der echten Seite ausprobieren, statt in Figma zu raten:
 *            die Schrift-Rollen der Seite (CSS-Variablen wie --font-display) tauschen, ein Element
 *            anklicken und Familie/Größe/Gewicht ändern, eine lokale Schriftdatei laden. Am Ende
 *            "CSS kopieren" gibt das Ergebnis als normales CSS zum Übernehmen in die Stylesheets.
 *            Nur im Dev-Server; in den Build kommt es nie.
 * Ablauf:    1. Das Panel lebt in einem Shadow Root (attachShadow): Das CSS der Seite erreicht es nicht,
 *               und die Schriftänderungen der Seite verändern das Panel nicht. `:host { all: initial }`.
 *            2. Die Änderungen landen in EINEM <style> im <head> der Seite, mit !important, damit sie
 *               gewinnen. Kopiert wird dieselbe Regel ohne !important.
 *            3. Element wählen: pointermove (Capture) zeigt einen Rahmen, der nächste Klick wird in der
 *               Capture-Phase abgefangen (der Klick löst auf der Seite nichts aus) und ergibt einen
 *               Selektor (id, sonst Klassen ohne Zustandsklassen, sonst Pfad mit >). Klicks im Panel
 *               selbst erkennt composedPath().
 *            4. Lokale Schriftdatei: new FontFace(name, arrayBuffer).load(), dann document.fonts.add().
 *               Nichts wird hochgeladen.
 *            5. Zustand in localStorage (best effort), damit ein Neuladen das Experiment behält.
 * Herkunft:  eigenes Projekt (privat): src/dev/font-tool.ts (dort zusätzlich Galerie aus einem lokalen Ordner per
 *            import.meta.glob, Google-Fonts nach Name, Grundgröße, A+/A−)
 * Braucht:   nichts. Im Projekt nur im Dev-Server laden, z. B. mit Vite:
 *              if (import.meta.env.DEV) import("./dev-schriftwerkzeug-shadow-dom").then((m) => m.mountFontTool());
 *            Der dynamische Import hinter der Build-Konstante fällt im Build komplett weg.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable dev-schriftwerkzeug-shadow-dom.ts,
 *            dann dev-schriftwerkzeug-shadow-dom.html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): Panel-Styles werden
 *            vom Seiten-CSS (* { color: red }) nicht erreicht; Rolle --font-display auf "Georgia"
 *            ändert die Überschrift; Element wählen, Klick auf einen Link wird geschluckt (kein
 *            Hash-Wechsel), Selektor ".lead > a" erscheint; für ".lead" wirkt Größe 30px; kopiertes CSS
 *            ohne !important; nach Neuladen bleibt die Änderung; eine lokale .woff2 wird per FontFace
 *            geladen. Kopieren in die Zwischenablage selbst nicht geprüft (headless ohne Berechtigung).
 */

type Rule = { family?: string; size?: string; weight?: string };
type State = { vars: Record<string, string>; rules: Record<string, Rule> };

export interface FontToolOptions {
  /** Die Schrift-Rollen der Seite (CSS-Variablen mit font-family-Werten). */
  roles?: { v: string; label: string; fallback: string }[];
  storageKey?: string;
}

const FIELDS: { k: keyof Rule; css: string; label: string; ph: string }[] = [
  { k: "family", css: "font-family", label: "Schrift", ph: "z. B. Georgia" },
  { k: "size", css: "font-size", label: "Größe", ph: "2.4rem, 48px, clamp(…)" },
  { k: "weight", css: "font-weight", label: "Gewicht", ph: "400, 700" },
];

// Ein nackter Name bekommt Anführungszeichen und eine Ersatzschrift; was schon wie ein Stack aussieht
// (Komma, Anführungszeichen, var()), bleibt wie getippt.
function stack(value: string, fallback: string): string {
  const v = value.trim();
  if (!v) return "";
  if (/[,"'(]/.test(v) || ["system-ui", "sans-serif", "serif", "monospace"].includes(v)) return v;
  return `"${v}", ${fallback}`;
}

function buildCss(s: State, roles: NonNullable<FontToolOptions["roles"]>, important: boolean): string {
  const imp = important ? " !important" : "";
  const out: string[] = [];
  const vars = roles.filter((r) => s.vars[r.v]?.trim()).map((r) => `  ${r.v}: ${stack(s.vars[r.v], r.fallback)}${imp};`);
  if (vars.length) out.push(`:root {\n${vars.join("\n")}\n}`);
  for (const [sel, r] of Object.entries(s.rules)) {
    const decls = FIELDS.filter((f) => r[f.k]?.trim()).map((f) =>
      `  ${f.css}: ${f.k === "family" ? stack(r.family!, "sans-serif") : r[f.k]!.trim()}${imp};`);
    if (decls.length) out.push(`${sel} {\n${decls.join("\n")}\n}`);
  }
  return out.join("\n\n");
}

/** Lesbarer Selektor: id, sonst Klassen (ohne Zustandsklassen), sonst Pfad über die Eltern. */
function selectorFor(el: Element): string {
  if (el === document.body) return "body";
  if (el.id) return `#${CSS.escape(el.id)}`;
  const cls = [...el.classList].filter((c) => !/^(is-|has-|active|open)/.test(c));
  if (cls.length) return `.${cls.map((c) => CSS.escape(c)).join(".")}`;
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  return !parent || parent === document.body ? tag : `${selectorFor(parent)} > ${tag}`;
}

export function mountFontTool(o: FontToolOptions = {}): void {
  const roles = o.roles ?? [{ v: "--font-display", label: "Überschriften", fallback: "sans-serif" }, { v: "--font-body", label: "Text", fallback: "sans-serif" }];
  const KEY = o.storageKey ?? "dev.fonttool";
  let s: State = { vars: {}, rules: {} };
  try { s = { ...s, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { /* leer anfangen */ }

  const pageStyle = document.createElement("style");
  pageStyle.id = "font-tool-style";
  document.head.append(pageStyle);
  const apply = () => {
    pageStyle.textContent = buildCss(s, roles, true);
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* nur für diese Sitzung */ }
  };

  // ── Panel im Shadow Root ──
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483000";
  document.body.append(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font: 12px/1.35 system-ui, sans-serif; color: #eee; }
  .toggle { position: fixed; left: 12px; bottom: 12px; pointer-events: auto; width: 40px; height: 40px; border-radius: 50%;
    border: 1px solid #555; background: #111; font-weight: 700; cursor: pointer; }
  .panel { position: fixed; left: 12px; bottom: 60px; width: 320px; max-height: calc(100vh - 80px); overflow: auto;
    pointer-events: auto; background: #151515f2; border: 1px solid #444; border-radius: 8px; padding: 10px; }
  .panel[hidden], .hl[hidden] { display: none; }
  h3 { font-weight: 700; font-size: 11px; text-transform: uppercase; color: #aaa; margin: 10px 0 6px; }
  label { display: grid; grid-template-columns: 90px 1fr; align-items: center; gap: 6px; margin: 4px 0; }
  input, button { background: #222; border: 1px solid #444; border-radius: 4px; padding: 4px 6px; min-width: 0; }
  button { cursor: pointer; }
  .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 4px 0; }
  .muted { color: #999; }
  .hl { position: fixed; pointer-events: none; outline: 2px solid #2b5cff; background: #2b5cff22; }
</style>
<div class="hl" hidden></div>
<button class="toggle" type="button" title="Schriftwerkzeug (nur Dev)">Aa</button>
<div class="panel" hidden>
  <h3>Schrift-Rollen</h3><div class="roles"></div>
  <h3>Element</h3>
  <div class="row"><button class="pick" type="button">Element wählen</button></div>
  <label>Selektor <input class="sel" placeholder="z. B. .lead"></label>
  <div class="computed muted"></div>
  <div class="fields"></div>
  <h3>Lokale Schrift</h3>
  <div class="row"><input class="file" type="file" accept=".ttf,.otf,.woff,.woff2"></div>
  <h3>Ergebnis</h3>
  <div class="row"><button class="copy" type="button">CSS kopieren</button><button class="reset" type="button">Zurücksetzen</button><span class="msg muted"></span></div>
</div>`;
  const $ = <T extends HTMLElement = HTMLElement>(q: string) => root.querySelector(q) as T;
  const panel = $(".panel");
  const hl = $(".hl");
  const sel = $<HTMLInputElement>(".sel");
  const msg = $(".msg");
  $(".toggle").addEventListener("click", () => { panel.hidden = !panel.hidden; });

  for (const r of roles) {
    const lab = document.createElement("label");
    lab.textContent = r.label;
    const inp = document.createElement("input");
    inp.dataset.role = r.v;
    inp.placeholder = getComputedStyle(document.documentElement).getPropertyValue(r.v).trim().slice(0, 40);
    inp.value = s.vars[r.v] ?? "";
    inp.addEventListener("input", () => { s.vars[r.v] = inp.value; apply(); });
    lab.append(inp);
    $(".roles").append(lab);
  }

  const inputs = new Map<keyof Rule, HTMLInputElement>();
  for (const f of FIELDS) {
    const lab = document.createElement("label");
    lab.textContent = f.label;
    const inp = document.createElement("input");
    inp.dataset.field = f.k;
    inp.placeholder = f.ph;
    inp.addEventListener("input", () => {
      const key = sel.value.trim();
      if (!key) return;
      (s.rules[key] ??= {})[f.k] = inp.value;
      apply();
    });
    lab.append(inp);
    inputs.set(f.k, inp);
    $(".fields").append(lab);
  }
  const showSelector = () => {
    const key = sel.value.trim();
    for (const [k, inp] of inputs) inp.value = s.rules[key]?.[k] ?? "";
    let el: Element | null = null;
    try { el = key ? document.querySelector(key) : null; } catch { $(".computed").textContent = "Ungültiger Selektor"; return; }
    const cs = el && getComputedStyle(el);
    $(".computed").textContent = cs ? `jetzt: ${cs.fontSize}, ${cs.fontWeight}, ${cs.fontFamily.slice(0, 50)}` : key ? "Kein Treffer" : "";
  };
  sel.addEventListener("input", showSelector);

  // ── Element wählen ──
  const onMove = (e: PointerEvent) => {
    const el = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x !== host && x !== document.documentElement);
    if (!el) { hl.hidden = true; return; }
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    hl.hidden = false;
  };
  const stopPick = () => {
    hl.hidden = true;
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("click", onPick, true);
  };
  const onPick = (e: MouseEvent) => {
    if (e.composedPath().includes(host)) return; // Klick ins Panel: kein Treffer
    e.preventDefault(); // der Klick soll auf der Seite nichts auslösen (Links, Knöpfe)
    e.stopPropagation();
    stopPick();
    const el = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x !== host);
    if (el) { sel.value = selectorFor(el); showSelector(); }
  };
  $(".pick").addEventListener("click", () => {
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("click", onPick, true);
  });

  // ── Lokale Schriftdatei (bleibt im Browser) ──
  $<HTMLInputElement>(".file").addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const name = file.name.replace(/\.[^.]+$/, "");
    try {
      const face = await new FontFace(name, await file.arrayBuffer()).load();
      document.fonts.add(face);
      msg.textContent = `geladen: ${name}`;
    } catch {
      msg.textContent = "keine lesbare Schriftdatei";
    }
  });

  $(".copy").addEventListener("click", async () => {
    const css = buildCss(s, roles, false);
    try { await navigator.clipboard.writeText(css); msg.textContent = "kopiert"; }
    catch { console.log(css); msg.textContent = "in der Konsole"; }
    (window as unknown as { __fontToolCss?: string }).__fontToolCss = css; // für Tests
  });
  $(".reset").addEventListener("click", () => {
    s = { vars: {}, rules: {} };
    root.querySelectorAll<HTMLInputElement>("input:not([type=file])").forEach((i) => { i.value = ""; });
    apply();
  });

  apply();
}
