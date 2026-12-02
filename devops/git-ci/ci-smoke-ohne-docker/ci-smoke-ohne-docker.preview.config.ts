/*
 * CI-Smoke ohne Docker, Teil 1: `vite preview` mit /api-Proxy ersetzt nginx
 * Wozu:      Online liefert nginx das gebaute Frontend aus und reicht /api an die API weiter. In der CI soll ein
 *            Smoke-Test Seite und API unter EINER Adresse finden, ohne Docker-Build (dauert, braucht Registry-Cache).
 *            `vite preview` serviert dist/ ohnehin; mit einem Proxy-Eintrag übernimmt es auch die /api-Weiterleitung.
 * Ablauf:    1. Die Build-Einstellungen des Projekts (base, build.outDir, Plugins) per mergeConfig übernehmen,
 *               damit Preview genau das ausliefert, was der Build erzeugt hat. Nichts doppelt pflegen.
 *            2. root auf den Frontend-Ordner setzen (die Datei liegt woanders, z. B. unter .github/ci/).
 *            3. preview.proxy: /api → http://localhost:$API_PORT. strictPort, damit ein belegter Port laut scheitert
 *               statt still auf einen anderen auszuweichen, den der Smoke-Test nicht kennt.
 * Herkunft:  myWebLib: .github/ci/s2-preview.config.ts, .github/workflows/ci.yml (Job s2-smoke)
 * Braucht:   vite 5+ (mergeConfig, preview.proxy). Der Workflow steht in ci-smoke-ohne-docker.yml daneben.
 * Starten:   npx vite build && npx vite preview --config .github/ci/ci-smoke-ohne-docker.preview.config.ts
 * Geprüft:   ja, am 2026-12-02 mit vite 8.3.8 und Node 22.23: kleines Projekt gebaut, preview mit dieser Datei
 *            gestartet, Seite und /api/health (an einen Node-Server auf API_PORT weitergereicht) per curl abgerufen.
 *            Ohne "type": "module" in der package.json warnt vite 8, dass ESM-Konfigs künftig .mjs brauchen.
 */
import { resolve } from "node:path";
import { mergeConfig } from "vite";
// Pfad zur vite.config des Frontends, relativ zu dieser Datei anpassen
import base from "../../web/vite.config";

const api = process.env.API_PORT ?? "3000";

export default mergeConfig(base, {
  root: resolve(import.meta.dirname, "../../web"),
  preview: {
    port: Number(process.env.WEB_PORT ?? 8080),
    strictPort: true,
    proxy: { "/api": `http://localhost:${api}` },
  },
});
