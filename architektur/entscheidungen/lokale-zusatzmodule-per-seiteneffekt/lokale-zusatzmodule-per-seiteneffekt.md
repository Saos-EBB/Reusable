# Maschinenlokale Erweiterungen: gitignorierter Ordner, beim Start importiert, Selbstanmeldung

```
Wozu:      Zusatzfunktionen, die nur auf einer bestimmten Maschine existieren sollen (riskante oder private
           Modi), liegen in einem gitignorierten Ordner. Der Kern lädt beim Start, was dort liegt, und kennt
           die Inhalte nicht.
Ablauf:    1. Der Kern bietet eine Anmeldefunktion (register…) und eine Registry.
           2. Beim Start: Ordner local/ auflisten, jede .ts (ohne Tests) sortiert dynamisch importieren.
           3. Jedes Modul ruft beim Import die Anmeldefunktion auf (Seiteneffekt).
           4. Fehlt der Ordner, passiert nichts.
Herkunft:  eigenes Projekt (privat): scripts/routes/local-modules.ts, scripts/routes/auto.ts (registerAutoModus),
           test/local-modules.test.ts
Braucht:   eine Laufzeit, die .ts direkt lädt (Node 22 oder tsx)
Starten:   node lokale-zusatzmodule-per-seiteneffekt.ts   (Beispiel daneben)
Geprüft:   ja, am 2026-11-15 mit node lokale-zusatzmodule-per-seiteneffekt.ts (das Beispiel; dieser Text ist Erklärung)
```

## Problem

Ein Werkzeug hat eingebaute Modi (z. B. "Entwurf anlegen"). Auf der eigenen Maschine soll es zusätzlich Modi
geben, die nicht ins Repository gehören, etwa "direkt senden". Ein Feature-Flag reicht nicht: der Code läge
trotzdem im Repo und jeder, der es klont, könnte ihn einschalten.

## Lösung

- `local/` steht in `.gitignore`.
- Der Kern lädt beim Serverstart jede `.ts` daraus: `await import(pathToFileURL(path).href)`.
- Die Module melden sich selbst an, der Kern importiert sie nie namentlich:

```ts
// local/full-send.ts  (nur auf dieser Maschine)
import { registerMode } from '../core/modes.ts';
registerMode('fullSend', { label: 'Alles senden', run: async () => { /* … */ } });
```

Kniffe:

- `import()` braucht für absolute Pfade eine `file://`-URL (`pathToFileURL`), sonst scheitert es unter Windows
  und bei Sonderzeichen im Pfad.
- Dateien **sortiert** laden, damit die Reihenfolge auf jeder Maschine gleich ist.
- Testdateien (`*.test.ts`) und alles ohne `.ts` ausschließen.
- Die Anmeldefunktion lehnt Namen ab, die eingebaut sind: ein lokales Modul darf den Kern erweitern, nicht ersetzen.
- Fehlender Ordner ist der Normalfall (frischer Klon) und kein Fehler. Ein Fehler **in** einem Modul soll
  dagegen sichtbar bleiben und den Start abbrechen.

Grund: Die Quelle beschreibt den Mechanismus ("gitignored — nur auf dieser Maschine", "Fehlt der Ordner, passiert
nichts"); dass damit riskante Modi aus dem Repo bleiben, steht in der Projektbeschreibung (die direkt sendenden
Modi kommen aus gitignorierten `local/*.ts`). Eine ausformulierte Begründung gibt es nicht: Grund nicht dokumentiert.

## Aufbau

```
repo/
├─ core/modes.ts          registerMode(), eingebaute Modi, Registry
├─ core/local-modules.ts  loadLocalModules(dir)  ← einmal beim Start
├─ server.ts              await loadLocalModules(); danach Routen aufbauen
├─ local/                 ← gitignored
│   ├─ full-send.ts       ruft registerMode(...) beim Import
│   └─ full-send.test.ts  wird nicht geladen
└─ .gitignore             local/
```

## Wann sinnvoll

- Ein persönliches Werkzeug, dessen Repo öffentlich oder geteilt ist, mit Funktionen nur für den Besitzer.
- Erweiterungen sind selten und klein; eine Anmeldefunktion als Schnittstelle genügt.
- Experimente, die erst später (oder nie) in den Kern wandern.

## Wann nicht

- Die Erweiterung wird auf mehreren Maschinen gebraucht: dann gehört sie ins Repo (hinter eine Einstellung)
  oder in ein eigenes Paket.
- Fremder Code soll geladen werden: der Ordner wird ungeprüft ausgeführt. Das ist kein Plugin-System mit
  Rechten, nur ein Importmechanismus für eigenen Code.
- Die Anwendung wird gebaut und ausgeliefert (Bundle, Container): dort gibt es den Ordner nicht.

## Nachteile

- Kein Backup, keine Versionsgeschichte, kein Review: was in `local/` liegt, ist weg, wenn die Platte weg ist.
- Verhalten hängt von der Maschine ab. Bei "geht bei mir nicht" zuerst in `local/` schauen.
- Ändert der Kern die Anmeldefunktion, brechen lokale Module ohne dass CI es merkt.
- Seiteneffekt-Importe sind schwer zu durchsuchen: nichts im Repo verweist auf den registrierten Namen.

## Herkunft

instantJobbot `scripts/routes/local-modules.ts` (`loadLocalModules`), `scripts/routes/auto.ts`
(`registerAutoModus`, lehnt eingebaute Namen ab), `test/local-modules.test.ts`.
