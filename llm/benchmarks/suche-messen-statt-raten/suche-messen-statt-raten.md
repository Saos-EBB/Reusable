# RAG-Suche messen statt raten: Fragenset, Trefferquote, Sweep, verblindetes Urteil, Dev/Test-Trennung

```
Wozu:      Ob eine Änderung an der Suche (Stemming, Gewichte, Embeddings, Query-Expansion) die Antworten besser
           macht, sieht man nicht an drei Probefragen. Man braucht ein festes Fragenset, eine billige Kennzahl
           für die Suche und eine teure, faire für die Antworten.
Ablauf:    1. Fragenset: ~50 echte Fragen, wie man sie wirklich stellt (Umgangssprache, de/en gemischt), je mit
              der Datei, die die Antwort enthält. Aufteilen in Dev (zum Tunen) und Test (nur am Ende anfassen).
           2. Billige Kennzahl ohne Modell: "Kontext-Treffer" = die richtige Datei ist unter den Abschnitten, die
              das Modell wirklich sieht (nicht nur "unter den Top 30").
           3. Sweep: alle Parameter-Kombinationen gegen Dev, in Sekunden, ohne Modell.
           4. Teure Kennzahl: echte Antworten erzeugen und von einem Richter bewerten lassen, der NICHT weiß,
              welche Variante welche Antwort schrieb (gemischte Reihenfolge, anonyme Labels).
           5. Erst dann Test anfassen, einmal. Liegt Test deutlich unter Dev, wurde auf Dev überangepasst.
Herkunft:  eigenes Projekt (privat): system/bench/retrieval_eval.py, retrieval_sweep.py, answer_eval.py; Fragenset privat
           (reports/retrieval/, nicht im Git - es enthält echte Projektfragen)
Braucht:   Python, das Such-Modul; für Schritt 4 das Modell und einen Richter (Mensch oder starkes LLM)
Starten:   python bench/retrieval_sweep.py fragen.json --split dev; python bench/answer_eval.py fragen.json --out antworten.json
Geprüft:   ja, 2026-11-25/26 an zwei echten Repos (myweblib, stufftoresuse), 52 Fragen
```

## Ergebnisse, die sich übertragen lassen

Alle Änderungen zusammen (Umlaut-Faltung, leichtes de/en-Stemming, camelCase, Präfix/Kompositum-Varianten,
gewichtete Felder, Packen "erst verschiedene Dateien", Modell-Suchbegriffe immer mit Gewicht 0.3):

| Kennzahl | vorher | nachher |
|---|---|---|
| richtige Datei im Modell-Kontext | 54 % | **87 %** |
| verblindetes Urteil "beantwortbar aus dem Kontext", Dev | 65 % | **90 %** |
| dasselbe, zurückgehaltenes Test-Set | 66 % | **84 %** |
| erfundene Zitate (Nummer ohne Quelle) | - | 0 |
| Embeddings (EmbeddingGemma, auch hybrid mit BM25) | - | kein Gewinn, nicht übernommen |

Nicht beantwortbare Fragen wurden abgelehnt statt erfunden. Dev und Test liegen nah beieinander: nicht überangepasst.

## Was wir dabei gelernt haben

- **Die Suche war das Problem, nicht das Modell.** Sieht das Modell die richtige Datei, antwortet auch ein 4B gut.
- **"Top 30 enthält die Datei" ist eine geschönte Zahl.** Zählen, was nach dem Packen im Prompt landet.
- **Embeddings lohnen sich nicht automatisch.** Bei Doku mit eindeutigen Fachbegriffen und Dateinamen schlägt
  gut getuntes BM25 + Query-Expansion ein kleines Embedding-Modell; Expansion löst die Umschreibungen
  ("sauber runterfahren" → graceful shutdown), für die man Embeddings sonst holt.
- **Query-Expansion "immer" schlägt "nur bei schwachen Treffern"**: das Modell kostet ~4 s, die Abdeckungs-Schwelle
  irrt sich zu oft.
- **Der Richter muss verblindet sein.** Ein Richter, der weiß, welche Antwort "die neue" ist, bestätigt sie.
- **Fragenset privat halten** (echte Fragen verraten Projektdetails) und nie zum Tunen auf Test schauen.
- Ein Cache der zerlegten Abschnitte pro Datei auf Platte (Schlüssel = Parameter + Version, atomar geschrieben)
  machte jede Frage 6 s schneller; er muss beim Ändern der Parameter ungültig werden, sonst misst man Altes.
