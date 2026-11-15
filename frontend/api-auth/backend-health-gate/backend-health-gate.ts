/*
 * Erreichbarkeit des Backends prüfen und sonst eine Offline-Seite zeigen (Vanilla-TS)
 *
 * Wozu:      Eine zentrale Stelle, die weiß, ob das Backend lebt. Sie fragt regelmäßig einen
 *            billigen Endpunkt und schaltet zwischen Inhalt und Ersatzseite um.
 * Ablauf:    1. Health-URL aus dem Ursprung der API-URL ableiten.
 *            2. watchBackendHealth(): sofort und dann alle 30 s GET /health, jede Anfrage mit
 *               4 s Timeout über AbortController.
 *            3. Zustand ist `checking` (noch keine Antwort), `healthy` oder `unhealthy`;
 *               gemeldet wird nur bei Änderung.
 *            4. Das Gate zeigt die Ersatzseite NUR bei `unhealthy`.
 *            5. Die zurückgegebene Funktion beendet alles (Intervall, laufende Anfrage).
 * Herkunft:  YourBrand: frontend/hooks/useBackendHealth.ts, components/BackendHealthGate.tsx
 * Braucht:   nichts zur Laufzeit außer einem Backend mit GET /health; geprüft mit tsc 6.0.2.
 * Starten:   npx tsc --target es2022 --module es2022 backend-health-gate.ts
 *            dann backend-health-gate.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium, /health per
 *            Route simuliert, Uhr vorgespult).
 */

type BackendHealth = "checking" | "healthy" | "unhealthy";

interface HealthOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

const API_BASE = "http://localhost:3000/api/v1";
// /health liegt meist NICHT unter dem API-Präfix (/api/v1), sondern an der Wurzel des
// Backends, damit Load-Balancer und Container-Checks es ohne Versionspfad finden.
// Deshalb nur den Ursprung (Schema + Host + Port) der API-URL nehmen.
const HEALTH_URL = `${new URL(API_BASE).origin}/health`;

function watchBackendHealth(
  healthUrl: string,
  onChange: (status: BackendHealth) => void,
  { intervalMs = 30_000, timeoutMs = 4_000 }: HealthOptions = {},
) {
  let status: BackendHealth = "checking";
  let stopped = false;
  let inFlight: AbortController | null = null;

  const set = (next: BackendHealth) => {
    // Nach stop() nichts mehr melden: Eine Antwort, die später eintrifft, darf keine
    // Oberfläche anfassen, die es vielleicht nicht mehr gibt.
    if (stopped || next === status) return;
    status = next;
    onChange(next);
  };

  async function check() {
    // fetch hat von sich aus kein Timeout. Hängt der Server (nimmt die Verbindung an,
    // antwortet aber nie), würde die Anfrage minutenlang offen bleiben und der Zustand
    // bliebe auf dem letzten Stand stehen.
    const controller = new AbortController();
    inFlight = controller;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // cache: "no-store", damit kein Zwischenspeicher ein altes 200 liefert.
      const res = await fetch(healthUrl, { signal: controller.signal, cache: "no-store" });
      set(res.ok ? "healthy" : "unhealthy");
    } catch {
      // Netzwerkfehler, CORS-Fehler und der eigene Abbruch landen alle hier.
      set("unhealthy");
    } finally {
      clearTimeout(timeout);
      if (inFlight === controller) inFlight = null;
    }
  }

  void check();
  const interval = setInterval(check, intervalMs);

  return {
    /** Sofort prüfen, z. B. für einen „Erneut versuchen"-Knopf. */
    checkNow: check,
    stop() {
      stopped = true;
      clearInterval(interval);
      inFlight?.abort();
    },
  };
}

// ── Das Gate ────────────────────────────────────────────────────────────────

const appView = document.getElementById("app");
const offlineView = document.getElementById("offline");

if (appView && offlineView) {
  const watcher = watchBackendHealth(HEALTH_URL, (status) => {
    // Bei `checking` bleibt der Inhalt stehen. Würde man während der ersten Prüfung schon
    // die Ersatzseite (oder einen Spinner) zeigen, flackerte sie bei JEDEM Seitenaufruf
    // kurz auf, auch wenn alles in Ordnung ist.
    const offline = status === "unhealthy";
    appView.hidden = offline;
    offlineView.hidden = !offline;
    document.documentElement.dataset.backend = status;
  });
  document.getElementById("retry")?.addEventListener("click", () => void watcher.checkNow());
  // Beim Verlassen der Seite aufräumen (in einer SPA: beim Abbau der Ansicht).
  window.addEventListener("pagehide", () => watcher.stop());
}
