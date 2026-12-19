# Entscheidung: Freitext als eigene Datei neben dem Datensatz, Zugriff nur über das Storage-Interface

```
Wozu:      Langer, von Hand editierbarer Text (hier: ein Brief zu einem Datensatz) bleibt eine eigene .md-Datei
           und wandert nicht ins JSON des Datensatzes. Gelesen und geschrieben wird er nur über getBrief/saveBrief.
Ablauf:    1. Datensatz liegt als {name}_{id8}.json, der Brief als {name}_{id8}.md in einem Nachbarordner.
           2. Gefunden wird nur über das id-Präfix am Dateinamen, der lesbare Teil ist Dekoration.
           3. Alle Aufrufer gehen über das Storage-Interface, niemand baut den Pfad selbst.
Herkunft:  eigenes Projekt (privat): docs/adr/0001-anschreiben-storage.md, lib/anschreiben-datei.ts, storage/json-store.ts,
           Stil der Entscheidungseinträge: docs/architecture.md
Braucht:   nichts
Starten:   node adr-brief-als-eigene-datei.ts   (Beispiel daneben)
Geprüft:   ja, am 2026-11-15 mit node adr-brief-als-eigene-datei.ts (das Beispiel; dieser Text ist Erklärung)
```

## Problem

Zu einem Datensatz (JSON-Datei pro Eintrag) gehört ein langer Fließtext, der in der Oberfläche in einem
Textfeld von Hand bearbeitet wird. Zwei Fragen:

1. Gehört der Text als Feld ins JSON oder in eine eigene Datei?
2. Wer weiß, wo die Datei liegt?

Im Ursprungsprojekt leiteten vier Stellen den Pfad der Textdatei selbst aus Titel, Firma, **Datum** und
id-Präfix ab. Das Datum gehört aber nicht zur Identität: ein erneutes Einlesen oder das Zusammenführen von
Dubletten änderte es, damit änderte sich der errechnete Dateiname, und der schon geschriebene Brief war für
seinen eigenen Datensatz unsichtbar. Gemessen: 46 von 101 Dateien.

## Lösung

1. Der Text bleibt **bewusst** eine eigene `.md`. Grund laut ADR: ein großer Freitext im Datensatz bläht die
   JSON-Datei auf und vermischt strukturierte Felder mit editierbarem Text.
2. Der Zugriff läuft nur über das Storage-Interface (`getBrief` / `saveBrief`). Die Namensregel lebt an genau
   einer Stelle dahinter.
3. Gesucht wird ausschließlich über das id-Präfix (`…_{id8}.md`), nie über veränderliche Namensteile. Neue
   Dateien bekommen kein Datum mehr in den Namen.
4. Beim Schreiben wird eine Datei, die denselben Datensatz unter einem alten Namen meint, entfernt. Sonst
   lägen zwei Dateien für eine id herum, und welche gefunden wird, hinge von der Reihenfolge von `readdir` ab.
5. Die Entscheidung steht als ADR im Repo, damit ein späterer Umbau die Trennung nicht für Zufall hält und
   „aufräumt“.

## Aufbau

```
data/
  records/  support-engineer_acme_3fa9c1d2.json    strukturierte Felder
  letters/  support-engineer_acme_3fa9c1d2.md      Freitext, von Hand editierbar
                                   ^^^^^^^^ id-Präfix: das Einzige, worüber gesucht wird

Aufrufer (UI-Route, Mailversand, Generator)
        |  getBrief(record) / saveBrief(record, text)
        v
   Storage-Interface  --->  eine Datei mit der Namensregel (finden, benennen, Altlast entfernen)
```

Form eines ADR (kurz halten): Titel mit Nummer, `Status: Angenommen — Datum`, Kontext (was ging schief, mit
Zahl), Entscheidung (nummeriert), Konsequenzen (auch: was noch nicht umgestellt ist).

Form eines Eintrags im Entscheidungslog (für kleinere Entscheidungen, neueste oben):

```
- **2026-10-09 — <Entscheidung in einem Satz>.** <gemessener Grund: Zahl, Messung, Beobachtung>.
```

## Wann sinnvoll

- Der Text ist lang, wird von Menschen gelesen und editiert (Diff, Editor, `grep` sollen direkt funktionieren).
- Datensätze werden oft komplett gelesen (Listen), der Text aber selten.
- Dateibasierte Ablage ohne Datenbank.

## Wann nicht

- Mit einer Datenbank: dort ist eine `text`-Spalte oder eine eigene Tabelle der einfachere Weg.
- Wenn Datensatz und Text immer gemeinsam und atomar geändert werden müssen.
- Bei kurzen Texten (ein paar Zeilen), die nie von Hand bearbeitet werden.

## Nachteile

- Zwei Dateien pro Eintrag können auseinanderlaufen (Datensatz gelöscht, Text bleibt liegen). Löschen und
  Zusammenführen müssen den Text mitnehmen.
- Kein gemeinsames atomares Schreiben über beide Dateien.
- Die Suche per `readdir` + Endung ist linear über den Ordner; bei sehr vielen Dateien braucht es einen Index.
- 8 Hex-Zeichen Präfix sind nicht kollisionsfrei, bei sehr großen Beständen länger wählen.
- Solange nicht alle Aufrufer umgestellt sind, gibt es weiter Direktzugriffe am Interface vorbei. Das ADR
  nennt die offenen Stellen ausdrücklich.

## Herkunft

instantJobbot: `docs/adr/0001-anschreiben-storage.md` (ADR, angenommen 2026-09-13),
`lib/anschreiben-datei.ts` (Namensregel), `storage/json-store.ts` (`getBrief`/`saveBrief`),
`docs/architecture.md` (Entscheidungslog mit Datum und gemessenem Grund).
