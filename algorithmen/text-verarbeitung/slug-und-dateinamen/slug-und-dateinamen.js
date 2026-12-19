/*
 * Slugs für Dateinamen und URLs (JavaScript-Fassung ohne Typen)
 *
 * Wozu:      Aus beliebigem Text einen Namen machen, der in Dateinamen, Ordnernamen und URL-Pfaden
 *            gefahrlos ist: nur a-z, 0-9 und Bindestrich.
 * Ablauf:    1. Klein schreiben, Umlaute ausschreiben, Akzente abwerfen.
 *            2. Jede Folge anderer Zeichen zu EINEM "-", Bindestriche an den Rändern weg.
 *            3. fileSlug kürzt zusätzlich auf 40 Zeichen; searchSlug kürzt nicht.
 * Herkunft:  eigenes Projekt (privat): web/api/_mail.js (ordner); ausführlicher in eigenes Projekt (privat): lib/slugify.ts
 * Braucht:   nichts (geprüft mit Node 22; läuft unverändert im Browser).
 * Starten:   node slug-und-dateinamen.js
 * Geprüft:   ja, am 2026-11-15 mit node slug-und-dateinamen.js
 */
'use strict';

// Das Original (ordner) ersetzte nur Umlaute und Leerzeichen und setzte das Ergebnis in einen
// Shell-Befehl mit Pfad ein. Alles andere kam durch: "/", "..", ";", "$(...)". Wer einen Namen in
// Pfade oder Befehle einsetzt, braucht eine POSITIVLISTE (nur a-z0-9 bleibt), keine Ersetzungsliste.
// Befehle zusätzlich als Argument-Array starten (execFile/spawn), nie als zusammengeklebten String.
function normalize(text) {
  return String(text)
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/\p{M}/gu, '') // é -> e (erst NACH den Umlauten, sonst ä -> a)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Für Datei- und Ordnernamen: gekürzt; nach dem Schnitt hängende "-" entfernen.
function fileSlug(text, maxLength = 40) {
  const slug = normalize(text);
  return slug.length > maxLength ? slug.slice(0, maxLength).replace(/-+$/, '') : slug;
}

// Für URL-Pfade und Suchbegriffe: nie kürzen, sonst ändert sich still der Suchbegriff.
function searchSlug(text) {
  return normalize(text);
}

// --- Demo ---
const assertEqual = (actual, expected) => {
  if (actual !== expected) throw new Error(`erwartet "${expected}", bekommen "${actual}"`);
};

assertEqual(searchSlug('Tante Bär'), 'tante-baer');
assertEqual(searchSlug('  Größe & Maß: Übersicht!  '), 'groesse-mass-uebersicht');
assertEqual(searchSlug('Café Crème'), 'cafe-creme');
assertEqual(searchSlug('../../etc/passwd'), 'etc-passwd');
assertEqual(searchSlug('x; rm -rf ~ $(whoami)'), 'x-rm-rf-whoami'); // nichts Ausführbares bleibt übrig
assertEqual(searchSlug('???'), ''); // leer möglich: Aufrufer braucht einen Ersatzwert
assertEqual(fileSlug('Junior Fullstack JavaScript TypeScript Entwickler'), 'junior-fullstack-javascript-typescript-e');
assertEqual(fileSlug('a'.repeat(39) + ' bcd'), 'a'.repeat(39));
console.log('ok');
