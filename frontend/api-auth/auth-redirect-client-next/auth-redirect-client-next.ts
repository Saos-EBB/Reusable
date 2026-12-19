/*
 * Geschützte Seiten im Client: Umleiten auf Login mit sicherem Rücksprung (Vanilla-TS)
 *
 * Wozu:      Ein kleiner Hash-Router mit Wächter: Geschützte Ansichten schicken
 *            Nicht-Angemeldete zum Login und merken sich das Ziel in `?next=`. Nach dem
 *            Login geht es dorthin zurück, aber nur, wenn `next` ein Pfad der eigenen App ist.
 *            Das ist Komfort, kein Schutz: Wer den Code ändert, sieht die Ansicht trotzdem.
 *            Die Daten schützt allein das Backend.
 * Ablauf:    1. render() läuft bei jedem Wechsel der Adresse UND des Anmeldezustands.
 *            2. Braucht der Pfad ein Konto und fehlt der Nutzer: location.replace auf
 *               #/login?next=<pfad>, Ansicht leer lassen.
 *            3. Login speichert den Nutzer und springt zu safeNext(next).
 *            4. Abmelden setzt `leaving`, leert den Nutzer und geht in den öffentlichen Bereich;
 *               `leaving` verhindert, dass Schritt 2 dazwischen auf den Login umleitet.
 *            5. Beim Laden prüft checkSession(), ob das Sitzungs-Cookie noch gilt.
 * Herkunft:  eigenes Projekt (privat): frontend/app/(app)/layout.tsx, frontend/app/login/page.tsx
 * Braucht:   nichts zur Laufzeit; geprüft mit tsc 6.0.2.
 * Starten:   npx tsc --target es2022 --module es2022 auth-redirect-client-next.ts
 *            dann auth-redirect-client-next.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium).
 */

interface User { id: string; role: "user" | "admin"; nickname: string }

// ── Anmeldezustand: nur Anzeige-Daten in localStorage, mit Benachrichtigung ──
// Das eigentliche Token gehört in ein httpOnly-Cookie, das JavaScript nicht lesen kann.
const STORAGE_KEY = "demo-auth-user";
const listeners = new Set<() => void>();
const authStore = {
  get user(): User | null {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as User | null;
    } catch {
      return null; // kaputter Eintrag zählt wie abgemeldet
    }
  },
  set(user: User | null) {
    if (user) localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
    else localStorage.removeItem(STORAGE_KEY);
    listeners.forEach((listener) => listener());
  },
};

// ── Welche Pfade brauchen ein Konto? Eine Funktion, an einer Stelle. ─────────
const NEEDS_LOGIN = (path: string) => path.startsWith("/admin") || path === "/shop/orders";

/**
 * Open-Redirect-Schutz. `next` steht in der Adresse und kommt damit von jedem, der einen Link
 * verschicken kann. Erlaubt ist nur ein Pfad der eigenen App. Statt Zeichen-Regeln
 * ("beginnt mit /", "nicht //") löst der URL-Parser des Browsers das Ziel auf, genau wie beim
 * Navigieren: "//host", "/\host", "/<Tab>/host" (Tab und Zeilenumbruch fliegen raus),
 * "https://…" und "javascript:…" landen dabei auf einer anderen Herkunft und fallen auf den
 * Standard zurück. "/.//host" löst zu Pfad "//host" auf, der beim Navigieren wieder ein Host
 * wäre, deshalb auch das verboten.
 */
const BASE = "http://intern.invalid"; // nur zum Auflösen, wird nie aufgerufen
function safeNext(next: string | null, fallback: string): string {
  if (!next) return fallback;
  try {
    const url = new URL(next, BASE);
    if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

// "#/login?next=%2Fadmin" → { path: "/login", params: next=/admin }
function currentRoute() {
  const [path = "", query = ""] = location.hash.slice(1).split("?");
  return { path: path || "/shop", params: new URLSearchParams(query) };
}

// replace statt Zuweisung: Der Umleitungsschritt soll nicht im Verlauf stehen. Sonst führt
// "Zurück" vom Login auf die geschützte Seite, die sofort wieder umleitet.
const go = (path: string) => location.replace(`#${path}`);

// Abmelden aus einem geschützten Bereich: Das Leeren des Nutzers löst render() aus, und der
// Wächter würde zum Login schicken, bevor der Wechsel in den Shop greift. Das Flag
// unterdrückt genau das; auf einer öffentlichen Seite wird es wieder gelöscht.
let leaving = false;

const view = document.getElementById("view")!;
const account = document.getElementById("account")!;

function render() {
  const { path, params } = currentRoute();
  const user = authStore.user;

  account.replaceChildren();
  if (user) {
    const logoutButton = document.createElement("button");
    logoutButton.id = "logout";
    logoutButton.textContent = `Abmelden (${user.nickname})`;
    logoutButton.addEventListener("click", logout);
    account.append(logoutButton);
  }

  if (!NEEDS_LOGIN(path)) {
    leaving = false;
  } else if (!user) {
    // Nichts Geschütztes zeichnen, auch nicht kurz.
    view.replaceChildren();
    if (!leaving) go(`/login?next=${encodeURIComponent(path)}`);
    return;
  }

  if (path === "/login") {
    const button = document.createElement("button");
    button.id = "login";
    button.textContent = "Als Demo-Admin anmelden";
    // Echt wäre hier: POST /auth/login mit credentials: "include"; die Antwort setzt das Cookie.
    button.addEventListener("click", () => {
      const next = params.get("next");
      authStore.set({ id: "1", role: "admin", nickname: "demo" });
      go(safeNext(next, "/shop"));
    });
    view.replaceChildren(button);
  } else {
    const heading = document.createElement("h1");
    heading.textContent = path.startsWith("/admin") ? "Admin-Bereich" : "Shop";
    view.replaceChildren(heading);
  }
}

function logout() {
  leaving = true;
  authStore.set(null); // löst render() aus; ohne `leaving` ginge es jetzt zum Login
  go("/shop");
}

// Der gespeicherte Nutzer sagt nur, was beim letzten Besuch galt. Ob das Cookie noch gilt
// (abgelaufen, anderswo abgemeldet), weiß nur das Backend.
async function checkSession() {
  if (!authStore.user) return;
  try {
    const res = await fetch("http://localhost:3000/api/v1/auth/me", { credentials: "include" });
    // Nur ein klares 401 meldet ab. Ein Server, der kurz nicht antwortet, soll niemanden
    // aus der Oberfläche werfen.
    if (res.status === 401) authStore.set(null);
  } catch {
    /* Netzwerkfehler: Anzeige stehen lassen */
  }
}

// Selbsttest der einen sicherheitsrelevanten Funktion; console.assert meldet nur bei Fehler.
console.assert(safeNext("/admin", "/shop") === "/admin");
console.assert(safeNext("/admin?tab=2", "/shop") === "/admin?tab=2");
console.assert(safeNext("//evil.example", "/shop") === "/shop");
console.assert(safeNext("/\\evil.example", "/shop") === "/shop");
console.assert(safeNext("https://evil.example", "/shop") === "/shop");
console.assert(safeNext("javascript:alert(1)", "/shop") === "/shop");
console.assert(safeNext(null, "/shop") === "/shop");
console.assert(safeNext("/\t/evil.example", "/shop") === "/shop"); // so liefert URLSearchParams "%09"
console.assert(safeNext("/\n/evil.example", "/shop") === "/shop");
console.assert(safeNext("/%09/x", "/shop") === "/%09/x"); // bleibt kodiert, also ein Pfad
console.assert(safeNext("/%0a/x", "/shop") === "/%0a/x");
console.assert(safeNext("/\\x", "/shop") === "/shop");
console.assert(safeNext("//x", "/shop") === "/shop");
console.assert(safeNext("https://x", "/shop") === "/shop");
console.assert(safeNext("/.//evil.example", "/shop") === "/shop");

listeners.add(render);
window.addEventListener("hashchange", render);
render();
void checkSession();
