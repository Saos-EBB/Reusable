# Doku im Repo: Überblick, datierte Entscheidungen, Fehlerlog, Handoffs

> **Wozu:** Nach Monaten (oder für einen Agenten ohne Vorwissen) soll in zwei Minuten klar sein: Was ist das, wie
> starte ich es, wo liegt was, was ist ungewöhnlich, und WARUM wurde es so gebaut. Eine einzelne README schafft das
> nicht, sie wird entweder zu lang oder zu dünn. Stattdessen bekommt jede Frage eine eigene, kleine Datei mit festem Format.
> **Ablauf:** 1. Ordner `docs/` wie unten anlegen. 2. `overview.md` als einzige Einstiegsseite pflegen, alles andere
> von dort verlinken. 3. Jede Entscheidung und jeden größeren Fehler am selben Tag als datierten Eintrag festhalten.
> 4. Größere Aufträge als eigene Handoff-Datei schreiben. 5. Feste Regeln in `AGENTS.md`, sichtbare Änderungen in `CHANGELOG.md`.
> **Herkunft:** AoeGrinder: `docs/overview.md`, `docs/architecture.md`, `docs/handoff.md` (Anfang), `docs/handoffs/kosmetik.md` (Anfang),
> `docs/build-log.md` (Anfang), `CHANGELOG.md` (Anfang), `AGENTS.md`; YourBrand: `backend/docs/errors.md`,
> `backend/docs/architecture.md` (Abschnitt „Entscheidungen"), `backend/docs/adr/0001-matching-engine-isolated-module.md`,
> `backend/docs/adr/0001-(intern)` (Anfang)
> **Braucht:** nichts (Markdown).
> **Starten:** Die Vorlagen unten in ein neues Repo kopieren und die Beispieltexte ersetzen.
> **Geprüft:** nein, reine Textvorlage ohne ausführbaren Teil. Die Beispielinhalte sind erfunden (Projekt „Notizbuch").

## Aufbau

```
AGENTS.md                 feste Regeln, die immer gelten (kurz, wenige Punkte)
CHANGELOG.md              jede sichtbare Änderung, neueste oben
docs/
  overview.md             „Was ist los": die eine Einstiegsseite, höchstens eine Bildschirmseite Text
  architecture.md         Ordner, Schichten, Glossar, Entscheidungen (datiert, mit Grund)
  build-log.md            pro Schritt: was gebaut wurde und was bewusst NICHT
  errors.md               Fehlerlog: Symptom, Ursache, Fix
  handoff.md              laufender Stand: Regeln der Zusammenarbeit, Code-Karte, offene Punkte
  handoffs/<feature>.md   ein abgeschlossener Auftrag pro Feature
  adr/0001-<thema>.md     große Entscheidungen mit verworfenen Alternativen
maybeLater/               geparkter Code, wird nicht gebaut
```

Welche Frage beantwortet welche Datei:

| Frage | Datei |
|---|---|
| Was ist das, wie starte ich es, was ist ungewöhnlich? | `docs/overview.md` |
| Wie hängt der Code zusammen, wie heißt was? | `docs/architecture.md` |
| Warum ist das so gelöst und nicht anders? | `architecture.md` → Entscheidungen, große Themen in `docs/adr/` |
| Was wurde in diesem Schritt weggelassen? | `docs/build-log.md` |
| Diesen Fehler hatte ich doch schon mal? | `docs/errors.md` |
| Was genau soll für Feature X gebaut werden? | `docs/handoffs/x.md` |
| Was hat sich für den Nutzer geändert? | `CHANGELOG.md` |
| Was darf nie passieren? | `AGENTS.md` |

## Die Vorlagen

### docs/overview.md

Kurz halten. Jede Zeile der Tabelle und jede Besonderheit endet mit einem Link auf das Detail. Wird die Seite länger
als ein Bildschirm, wandert Text in die verlinkte Datei, nicht umgekehrt.

```markdown
# Notizbuch: Was ist los
> Ein Satz, was das Projekt ist und in welcher Phase es steckt.

**Stand:** Zwei, drei Sätze: was geht, was geht noch nicht.

## Loslegen
    npm install
    npm run dev      # Entwicklungsserver
    npm test         # alle Tests
    npm run check    # Typen + Prüfskripte

## Aufbau
| Teil | Was es macht | Details |
|---|---|---|
| `src/main.ts`, `state.ts` | Start-Reihenfolge, Zustand | [architecture](architecture.md) |
| `src/sync/` | Abgleich mit dem Server | [sync](handoffs/sync.md) |

## ⚠ Besonderheiten
- Gespeicherte IDs nie umbenennen, Code-Namen laufen über eine Tabelle → [Glossar](architecture.md#begriffe-im-code)
- Der Import läuft absichtlich zweimal (zweiter Lauf löst Verweise auf) → [import.ts](../src/import.ts)

## Wo steht was
- Offene Punkte → [handoff.md](handoff.md#offen)
- Warum etwas so gebaut wurde → [build-log.md](build-log.md)
- Alle Änderungen → [CHANGELOG.md](../CHANGELOG.md)
```

„Besonderheiten" ist der wertvollste Abschnitt: alles, was jemand mit gesundem Menschenverstand falsch machen würde
(absichtlich seltsame Werte, Reihenfolgen, die nicht geändert werden dürfen, gesperrte Funktionen). Ein Satz plus Link.

### docs/architecture.md

Drei Teile, die sich in der Praxis bewährt haben: Ordner-Tabelle, Glossar, Entscheidungen.

```markdown
## Ordner (Ist-Stand 12.03.2031)
| Ordner | Inhalt |
|---|---|
| `src/sync/` (6) | Abgleich, Konfliktregeln, Warteschlange |

## Begriffe im Code
Ein Begriff pro Konzept. Gespeicherte IDs bleiben, wie sie sind.

| Konzept | Name im Code | gespeichert (bleibt) |
|---|---|---|
| Notizbuch | `Notebook`, `notebookOf()` | Key `books` in `store.v1` |
| Schlagwort | `Tag` (nicht „Label", nicht „Kategorie") | Feld `t` im Export |

## Entscheidungen
- 2031-03-12: Abgleich läuft über eine Warteschlange im Client statt direkt. Grund: Offline-Änderungen gingen sonst
  verloren. Löst die Entscheidung vom 2031-02-20 (direkt senden) ab.
- 2031-03-02: Kein eigener Sync-Server-Prozess. Grund: ein Nutzer, die API schafft das mit. Wieder prüfen ab 50 Nutzern.
- 2031-02-20: `strict` ist aus. Grund: Code 1:1 aus dem Prototyp übernommen, erst lauffähig, dann streng.
```

Regeln für den Abschnitt „Entscheidungen":

- Immer Datum, immer Grund. Ein Eintrag ohne Grund ist in einem Jahr wertlos.
- Neueste oben. Alte Einträge werden nicht gelöscht oder umgeschrieben; eine neue Entscheidung nennt, welche frühere
  sie ablöst.
- Auch „bewusst nicht gemacht" gehört hierher (kein Microservice-Split, kein Framework-Wechsel), mit Grund und am
  besten mit der Bedingung, unter der man es neu bewertet. Sonst wird dieselbe Diskussion alle paar Monate neu geführt.
- Messwerte dazuschreiben, wenn es welche gibt („Antworten bis 2,8 MB blockierten den Event-Loop").

Die dritte Spalte im Glossar ist der Kniff: Namen im Code darf man aufräumen, Namen in gespeicherten Daten
(localStorage-Keys, Export-Felder, IDs in der Datenbank) nicht. Die Tabelle hält fest, welcher alte gespeicherte
Name zu welchem heutigen Begriff gehört.

### docs/adr/0001-thema.md

Nur für Entscheidungen, die mehr als einen Absatz brauchen, vor allem wenn Alternativen ernsthaft geprüft wurden.

```markdown
# ADR 0001: Konfliktlösung beim Abgleich

**Status:** Angenommen
**Datum:** 2031-03-12

## Kontext
Was ist das Problem, was sind die Randbedingungen.

## Entscheidung
Was wird gemacht, in zwei, drei Sätzen.

## Folgen
- Was wird dadurch einfacher.
- Was wird teurer (ehrlich hinschreiben).

## Geprüfte Alternativen
- **Letzter Schreiber gewinnt:** verworfen, verliert stillschweigend Text.
- **CRDT-Bibliothek:** zurückgestellt, für einen Nutzer zu schwer.
```

Fallstrick aus der Praxis: Nummern nicht doppelt vergeben (zwei Dateien `0001-…` nebeneinander). Vor dem Anlegen
`ls docs/adr` ansehen und hochzählen.

### docs/errors.md

Nur Fehler, deren Ursache nicht offensichtlich war oder die wiederkommen können. Neueste oben.

```markdown
## 2031-03-08: Abgleich legt Notizen doppelt an
**Symptom:** Was man gesehen hat, mit der wörtlichen Fehlermeldung (danach sucht man später).
**Ursache:** Erst lesen, dann anlegen: Zwei gleichzeitige Anfragen sehen beide „gibt es nicht".
**Fix:** `INSERT … ON CONFLICT DO NOTHING`; der Constraint entscheidet.
```

Drei feste Felder. Was unklar geblieben ist, steht ausdrücklich da („warum …, ist unklar"), statt eine Ursache zu erfinden.
Die wörtliche Meldung im Symptom macht den Eintrag per Suche auffindbar.

### docs/build-log.md

Pro Schritt ein kurzer Eintrag. Das Feld „Nicht gebaut" ist der Grund, warum es die Datei gibt: Es hält fest, was
absichtlich fehlt, damit es später niemand für einen Fehler hält.

```markdown
## 2031-03-12: feat(sync): Warteschlange im Client
**Was:** Änderungen landen erst lokal, ein Timer schickt sie gebündelt.
**Nicht gebaut:** kein Zusammenführen auf Zeichenebene, kein Fortschrittsbalken.
```

### docs/handoffs/feature.md

Ein Auftrag, den jemand ohne Rückfragen abarbeiten kann. Liegt im Repo, damit später nachlesbar ist, was verlangt war.

```markdown
# Handoff: Schlagwörter

Basis: main nach dem Merge von `sync`. Grund: nutzt die neue Warteschlange.

## Ziel
Ein Absatz: was am Ende geht. Was ausdrücklich nicht dazugehört.

## Regeln
- Eigener Branch `tags`. Ein Commit pro Schritt, CHANGELOG-Zeile im selben Commit. Nicht pushen.
- Keine neuen Pakete.
- Abbruchbedingung: Wenn ein Schritt bricht oder der Start mehr als 10 % langsamer wird: stoppen und melden.

## Schritt 1: Daten
Konkrete Dateien, Funktionen, IDs.

## Schritt 2: Oberfläche
…
```

Wichtig sind die messbare Abbruchbedingung und die Liste der Dinge, die NICHT neu erfunden werden sollen.

### AGENTS.md

Wenige, harte Regeln. Alles, was hier steht, gilt ohne Abwägen; darum gehört nur hinein, was wirklich nie verletzt
werden darf, plus der Lesepfad.

```markdown
# Regeln
## Grundregel: Keine Daten verlassen das Gerät ohne Zustimmung
- Kein Tracking, keine fremden Skripte. Niemals.

- Lies zuerst docs/overview.md, dann docs/handoff.md.
- CHANGELOG.md: Jede sichtbare Änderung bekommt im selben Commit eine Zeile, neueste oben.
```

### CHANGELOG.md

```markdown
# Changelog
Alle Änderungen, neueste oben. Warum etwas so gebaut wurde, steht in docs/build-log.md.

## 2031-03-12
- fix(sync): Notizen werden bei schlechtem Netz nicht mehr doppelt angelegt (vorher: zwei Kopien nach Timeout).
- feat(tags): Schlagwörter lassen sich umbenennen.
```

Aus Sicht des Nutzers schreiben, bei Fixes das alte Verhalten in Klammern nennen. Die Zeile entsteht im selben Commit
wie die Änderung; nachträglich sammeln funktioniert nicht.

### maybeLater/

Code, der vielleicht wiederkommt (ein gestrichenes Feature), liegt außerhalb von `src/` und wird nicht gebaut,
nicht getestet, nicht übersetzt. Besser als auskommentieren (verrottet im Weg) und besser als löschen, wenn man
ihn noch als Vorlage braucht. Eine Zeile unter „Besonderheiten" in der Übersicht nennt den Ordner.

## Wann sinnvoll
- Projekt lebt länger als ein paar Wochen oder wird in Abständen weitergebaut.
- Mehrere Bearbeiter oder KI-Agenten, die jedes Mal ohne Gedächtnis anfangen.

## Wann nicht
- Wegwerf-Prototyp: Dort reicht eine README mit Startbefehl.
- Wenn niemand die Disziplin „im selben Commit" hält: Eine veraltete Übersicht ist schlechter als keine.

## Nachteile
- Die Übersicht veraltet zuerst. Gegenmittel: fester Zeitpunkt zum Aktualisieren (nach jedem Feature) und ein Datum am „Ist-Stand".
- Dieselbe Information steht schnell an zwei Stellen (Code-Karte und Ordner-Tabelle). Eine Stelle bestimmen, die andere verlinkt nur.
- `handoff.md` als laufende Datei wächst unbegrenzt; Abgeschlossenes regelmäßig in `handoffs/` oder ins Changelog auslagern.
