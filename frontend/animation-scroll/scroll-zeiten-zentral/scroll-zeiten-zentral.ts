/*
 * Alle Animations-Zeiten in einer Datei, Reihenfolge wie die Seite
 *
 * Wozu:      Dauern, Verzögerungen und Scroll-Strecken liegen sonst verstreut in jedem
 *            Sektions-Modul. Beim Abstimmen ("der Zoom ist zu lang") sucht man dann an fünf
 *            Stellen. Hier steht jede JS-gesteuerte Zeit in EINEM Objekt, sortiert von oben
 *            nach unten wie die Sektionen der Seite. Die Module lesen nur; gedreht wird hier.
 * Ablauf:    1. Ein `TIMINGS`-Objekt, ein Block pro Sektion, jeder Wert mit Einheit im Kommentar.
 *            2. `as const`: Tippfehler beim Zugriff fallen beim Kompilieren auf, und kein Modul
 *               kann einen Wert versehentlich überschreiben.
 *            3. Die CSS-Hälfte (Hover, Fades) steht als Custom Properties in
 *               scroll-zeiten-zentral.css, weil CSS keine Werte aus einer .ts importieren kann.
 *            4. Kleine Helfer rechnen Einheiten um, damit die Umrechnung nicht in jedem
 *               Modul neu (und leicht anders) geschrieben wird.
 * Herkunft:  eigenes Projekt (privat): src/timings.ts (Grund laut Kopfkommentar dort: Zeiten an genau einer von
 *            zwei Stellen von Hand anpassen, nie in den Sektions-Modulen)
 * Braucht:   nichts (Node >= 22). Im Original lesen GSAP-Timelines diese Werte.
 * Starten:   node scroll-zeiten-zentral.ts
 * Geprüft:   ja, am 2026-11-15 mit node scroll-zeiten-zentral.ts (Node 22) und tsc --strict
 *
 * Der wichtigste Fallstrick: In einer Timeline, die an die Scroll-Position gekoppelt ist
 * ("scrub"), sind `duration`-Werte KEINE Sekunden. Es sind relative Gewichte innerhalb dieser
 * einen Timeline. Zu Strecke werden sie erst über `scrollPerUnit` (Pixel Scroll je Einheit).
 * Einen Tween zu verlängern heißt dort: Dieser Abschnitt bekommt mehr SCROLL-WEG.
 * Deshalb steht bei jedem Wert, welche Einheit er hat.
 */

export const TIMINGS = {
  // ── Kopfbereich: echte Zeit, läuft von selbst ───────────────────────────
  hero: {
    typeMs: 90,     // ms je Zeichen beim Eintippen
    deleteMs: 45,   // ms je Zeichen beim Löschen; schneller, wirkt wie bewusstes Wegwischen
    holdMs: 2200,   // ms, die der fertige Text stehen bleibt
  },

  // ── Übergang Sektion 1 → 2: angepinnt, an den Scroll gekoppelt ──────────
  transition: {
    scrollPerUnit: 700,      // px Scroll je Timeline-Einheit
    mobileScrollScale: 0.7,  // Faktor: kürzere Strecke auf schmalen Bildschirmen
    scrub: 0.4,              // s, um die die Timeline der Scroll-Position nachläuft (das IST echte Zeit)
    haltUnits: 0.2,          // Einheiten: Bild steht still
    zoomUnits: 2,            // Einheiten: Zoom
    fadeUnits: 0.3,          // Einheiten: Überschrift blendet ein
    // Ruhe am Ende: Der scrub-Nachlauf muss aufgeholt haben, bevor der Pin löst,
    // sonst springt das letzte Stück.
    endHoldUnits: 0.3,
  },

  // ── Kartenliste: angepinnt, an den Scroll gekoppelt ──────────────────────
  cards: {
    scrollPerUnit: 600, // px Scroll je Timeline-Einheit
    revealUnits: 1,     // Einheiten: eine Karte baut sich auf
    holdUnits: 0.6,     // Einheiten: Verweilen, wenn alle da sind
    scrub: 0.4,         // s Nachlauf
  },

  // ── Kopf- und Fußleiste: Schwelle, keine Dauer ──────────────────────────
  edgeNav: {
    edge: 0.1, // Anteil der Scroll-Strecke (0..1), in dem die Leisten sichtbar sind
  },
} as const;

type ScrubbedBlock = { scrollPerUnit: number; mobileScrollScale?: number };

/** Timeline-Einheiten → Pixel Scroll-Strecke (das, was als Pin-Länge gebraucht wird). */
export function unitsToScrollPx(block: ScrubbedBlock, units: number, isMobile = false): number {
  const scale = isMobile ? (block.mobileScrollScale ?? 1) : 1;
  return units * block.scrollPerUnit * scale;
}

/** Anteil eines Abschnitts an der ganzen Timeline (0..1): so viel vom Scroll-Weg bekommt er. */
export function shareOfTimeline(units: number, allUnits: readonly number[]): number {
  return units / allUnits.reduce((sum, u) => sum + u, 0);
}

// ── Demo ────────────────────────────────────────────────────────────────────
import assert from "node:assert/strict";

const t = TIMINGS.transition;
const beats = [t.haltUnits, t.zoomUnits, t.fadeUnits, t.endHoldUnits];
const totalUnits = beats.reduce((a, b) => a + b, 0);

// Pin-Länge der Sektion: Summe der Einheiten mal Pixel je Einheit.
assert.equal(Math.round(unitsToScrollPx(t, totalUnits)), 1960); // runden: 0.2 + 2 + 0.3 + 0.3 ist in Gleitkomma nicht exakt 2.8
assert.equal(Math.round(unitsToScrollPx(t, totalUnits, true)), 1372);

// Der Zoom bekommt gut 71 % des Scroll-Wegs. Verdoppelt man NUR zoomUnits, wächst sein
// Anteil, aber nicht auf das Doppelte: Gewichte sind relativ.
assert.ok(Math.abs(shareOfTimeline(t.zoomUnits, beats) - 2 / 2.8) < 1e-12);
const longerZoom = [t.haltUnits, t.zoomUnits * 2, t.fadeUnits, t.endHoldUnits];
assert.ok(shareOfTimeline(t.zoomUnits * 2, longerZoom) < 2 * shareOfTimeline(t.zoomUnits, beats));

// `as const` macht die Werte zu Literal-Typen und readonly; Zuweisen ist ein Compilerfehler:
// @ts-expect-error Cannot assign to 'scrub' because it is a read-only property.
const tryWrite = () => { TIMINGS.cards.scrub = 1; };
void tryWrite; // nie aufgerufen; zur Laufzeit schützt `as const` nicht (dafür Object.freeze)

console.log(`Pin-Länge Übergang: ${Math.round(unitsToScrollPx(t, totalUnits))} px, Zoom-Anteil ${(shareOfTimeline(t.zoomUnits, beats) * 100).toFixed(1)} %`);
console.log("alle Prüfungen bestanden");
