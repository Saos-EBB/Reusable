# Wiederverwendbares Modul als eigenes Paket im selben Repo und als eigenes Repo

```
Wozu:      Ein Baustein einer Website soll auch woanders nutzbar sein. Er bekommt im selben Repo einen eigenen
           Paketordner mit eigener package.json; alles Seitenspezifische bleibt in einer Adapter-Datei der Seite.
Ablauf:    1. packages/<name>/ mit package.json (main/exports → src/index.ts, peerDependencies), README, Lizenz.
           2. src/index.ts exportiert nur die öffentliche Schnittstelle.
           3. Das Paket kennt keine Pfade, kein Consent, kein DOM der Seite: alles kommt als Option herein.
           4. Die Seite importiert per relativem Pfad und bündelt ihre Eigenheiten in einer Adapter-Datei.
           5. Derselbe Ordnerinhalt liegt zusätzlich als eigenes Repo.
Herkunft:  eigenes Projekt (privat): packages/face-dots/package.json, packages/face-dots/src/index.ts,
           src/projects/face-dots-site.ts; eigenes Projekt (privat): package.json
Braucht:   einen Bundler, der TypeScript-Quellen direkt verarbeitet (im Original vite)
Starten:   node modul-als-paket-im-repo.ts   (Beispiel daneben: Paket und Adapter in einer Datei)
Geprüft:   nein, die package.json unten und der Import über einen Bundler sind nicht ausgeführt. Das Beispiel
           daneben läuft (am 2026-11-15 mit node modul-als-paket-im-repo.ts).
```

## Problem

Ein Modul (in der Quelle: Foto → interaktive Punkte auf einem Canvas) ist innerhalb einer Website entstanden,
ist aber für sich nützlich. Bleibt es zwischen den Seitendateien liegen, wachsen Seitendetails hinein:
Asset-Pfade, Consent-Abfrage, Selektoren. Zieht man es sofort in ein eigenes npm-Paket mit Build und
Veröffentlichung, bremst das die Arbeit an der Seite.

## Lösung

Der Mittelweg: Paketordner im Repo der Seite, ohne Build-Schritt.

```json
{
  "name": "dot-canvas",
  "version": "0.1.0",
  "type": "module",
  "main": "src/index.ts",
  "exports": { ".": "./src/index.ts" },
  "files": ["src", "README.md", "LICENSE"],
  "peerDependencies": { "some-heavy-lib": ">=1.0" }
}
```

- `main`/`exports` zeigen **direkt auf die TypeScript-Quelle**. Das funktioniert nur, wenn der Abnehmer einen
  Bundler hat, der TS versteht (Vite, esbuild). Für Node ohne Bundler oder für npm-Nutzer ohne TS braucht es
  einen Build nach `dist/` und `.d.ts`.
- `peerDependencies` statt `dependencies` für die schwere Bibliothek: der Abnehmer bringt sie mit, es gibt
  genau eine Kopie im Bundle.
- Die Seite importiert per relativem Pfad: `import { … } from '../../packages/dot-canvas/src'`. In der Quelle
  gibt es kein `workspaces`-Feld in der Wurzel-`package.json`; der Paketname wird also nirgends aufgelöst.
- Die **Adapter-Datei** der Seite (`src/…-site.ts`) ist die einzige Stelle, die das Paket importiert. Dort
  stehen Asset-Pfade, die Zustimmung des Besuchers vor dem Nachladen fremder Dateien und das Einhängen ins DOM.
- Das eigene Repo enthält denselben Ordner (in der Quelle zusätzlich `LICENSE` in `files`).

Grund nicht dokumentiert: warum relativer Pfad statt Workspaces und warum TS-Quelle statt Build, steht in keiner
der Quelldateien. Die Adapter-Datei beschreibt nur die Aufteilung ("kev.dev's side of the face-dots module").

## Aufbau

```
site/
├─ package.json                  (kein "workspaces")
├─ packages/dot-canvas/
│   ├─ package.json              main/exports → src/index.ts, peerDependencies
│   ├─ README.md  LICENSE
│   └─ src/index.ts              nur Re-Exporte der öffentlichen Schnittstelle
│       src/…                    Implementierung, kennt die Seite nicht
└─ src/projects/dot-canvas-site.ts   Adapter: Pfade, Consent, Mounten  ── import '../../packages/dot-canvas/src'

dot-canvas/   (eigenes Repo, gleicher Inhalt wie packages/dot-canvas)
```

## Wann sinnvoll

- Ein Baustein hat eine klare Schnittstelle und soll vorzeigbar oder in einem zweiten Projekt nutzbar sein.
- Alle Abnehmer bündeln mit einem TS-fähigen Bundler.
- Man will die Grenze erzwingen (Paket darf nichts aus der Seite importieren), ohne Veröffentlichungsaufwand.

## Wann nicht

- Mehrere Pakete mit Abhängigkeiten untereinander: dann echte Workspaces (npm/pnpm), damit Paketnamen aufgelöst
  und Abhängigkeiten einmal installiert werden.
- Das Paket soll auf npm für beliebige Nutzer taugen: dann Build, Typdeklarationen, `exports` auf `dist/`.
- Der Code ist nur an einer Stelle nützlich: ein Ordner ohne `package.json` reicht.

## Nachteile

- Zwei Kopien (Ordner im Seiten-Repo, eigenes Repo) müssen von Hand gleich gehalten werden; in der Quelle
  unterscheiden sich die beiden `package.json` bereits (Lizenzfeld).
- Die `peerDependencies` des Pakets prüft niemand, solange nur per relativem Pfad importiert wird: die Seite
  muss die Bibliothek selbst in ihren `dependencies` haben.
- TS-Quelle als Einstieg bindet an die Compiler-Einstellungen des Abnehmers (strict, target).
- Relative Importe quer durch das Repo (`../../packages/…`) brechen beim Verschieben von Dateien.

## Herkunft

kev.dev `packages/face-dots/package.json`, `packages/face-dots/src/index.ts`, `src/projects/face-dots-site.ts`;
faceDots `package.json` (dasselbe Paket als eigenes Repo).
