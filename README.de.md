[🇬🇧 English](README.md) · [🇩🇪 Deutsch](README.de.md)

# Reusable

Eine kuratierte, geprüfte Nachschlagesammlung mit 546 Code-Bausteinen (TypeScript, Python, Java, C#, C++, SQL, Shell) für Backend, Datenbank, Frontend, Sicherheit, DevOps, Algorithmen und LLM-Werkzeuge. Sie zeigt, wie ich Erarbeitetes aufhebe, statt es neu zu lösen.

<!-- SCREENSHOT: Stöber-Seite (stoebern.html), Startansicht und eine Snippet-Ansicht -->

## Die vier Zeilen

- **Warum**: Lösungen aus meinen eigenen Projekten blieben in diesen Repos vergraben, wurden neu geschrieben oder gingen mit einem stillgelegten Repo verloren. Ich wollte jede an einer Stelle behalten, mit Beleg, dass sie funktioniert.
- **Was ich gebaut habe**: 546 Snippets in 10 Bereichen. Jedes Snippet ist ein Ordner mit Code, Demo oder Test und einem Kopf: Wozu, Ablauf, Herkunft, Voraussetzungen, Starten, Wie geprüft. `docs/build-log.md` hält jeden Zugang mit genauem Befehl und Ergebnis fest. Ein kleines Python-Skript baut daraus eine offline lesbare, durchsuchbare Einzelseite.
- **Der schwere Teil**: der SSRF-sichere ausgehende Abruf. Den Hostnamen zu prüfen reicht nicht, denn `127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1` und `::ffff:10.0.0.1` zeigen alle auf interne Adressen. Das Snippet löst erst auf, prüft die echte Adresse gegen eine Sperrliste und hält die Verbindung auf ihr fest; der Test deckt jede dieser Schreibweisen ab.
- **Als Nächstes**: englische Köpfe in den Snippets und die Stöber-Seite als herunterladbare Demo.

## Was drin ist

| Bereich | Ordner | Beispiele |
|---|---|---|
| Datenbank | `db/` | idempotentes Guthaben-Ledger, Row-Level-Security mit festgehaltener Verbindung, Keyset-Pagination, BM25 in Postgres |
| Backend | `backend/` | Login ohne Konto-Enumeration, Webhooks, SSRF-sicherer Abruf, Queues, SSE |
| Frontend | `frontend/` | Theme ohne Flackern, CSP-Header, FLIP-Animation, Barrierefreiheit |
| Architektur | `architektur/` | modularer Monolith, Entscheidungen, Entwurfsmuster |
| DevOps | `devops/` | Backups, Compose-Deploys, CI, Monitoring |
| Testing | `testing/` | BOLA/IDOR-Test mit zwei Konten, SQL-Injection-Regressionsprobe, Lasttests |
| Algorithmen | `algorithmen/` | Datenstrukturen, Geometrie, Parser, prozedurale Erzeugung |
| Tools | `tools/` | CLI-Helfer, Lizenzprüfer, Desktop-Werkzeuge |
| Spieleentwicklung | `gamedev/` | Spielschleife, Kampfregeln, Audio |
| LLM | `llm/` | Anbieter-Failover, Fremdtext mit Nonce rahmen, Beweiszitate erden |

Gesamtliste: [`docs/index.md`](docs/index.md).

## Grundsätze

- Jedes Snippet nennt seine Herkunft. Meist mein eigener Code aus anderen Projekten (private heißen „eigenes Projekt (privat)“), wo sinnvoll in mehrere Sprachen übertragen.
- Geprüft, nicht nur geschrieben: Das Build-Log nennt je Snippet Befehl, Laufzeitversion und Ergebnis.
- Gebaut mit Claude Code als Helfer. Ich entscheide, prüfe und teste.
- Lizenzregel für fremde Quellen (`AGENTS.md`): nur Apache-2.0, MIT, BSD oder ISC. Copyleft nur nach meiner ausdrücklichen Freigabe und dann nur als Ideenquelle, nie als kopierter Code, mit Herkunft und Lizenz im Kopf.
- Kommentare und Köpfe sind auf Deutsch.

## Schnellstart

Der Kopf jedes Snippets sagt, wie man es startet. Beispiel (Node 22.18+, keine Pakete):

```
node --test backend/http-server/ssrf-sicherer-ausgehender-abruf/ssrf-sicherer-ausgehender-abruf.test.ts
```

Alles offline durchstöbern:

```
python3 tools/stoebern/bauen.py . stoebern.html
```

Das baut eine einzelne HTML-Seite mit Suche, Zufallswahl und kopierbarem Code. Eine fertige Kopie kommt später als Release-Anhang. Datenbank-Demos laufen nur gegen Wegwerf-Datenbanken in `demo_*`-Schemas.

## Tech-Stack

TypeScript (Node), Python, Java, C#, C++, SQL (PostgreSQL), Shell, HTML/CSS.

## Lizenz

Alle Rechte vorbehalten, siehe [LICENSE](LICENSE). Der Code ist öffentlich, damit man ihn lesen und prüfen kann. Nutzen, kopieren, ändern oder weitergeben ist ohne meine Erlaubnis nicht gestattet.

Hinweise zu Fremdem:
- `frontend/bausteine-widgets/java-im-browser-cheerpj-stdin/` lädt die CheerpJ-Laufzeit von deren CDN. Die Laufzeit liegt nicht in diesem Repo und hat eine eigene Lizenz (kostenlos nur für private, Lern- und nicht kommerzielle Nutzung; siehe cheerpj.com/licensing).
- `backend/auth/passwort-gegen-leaks-pruefen-hibp/` ruft die API von Have I Been Pwned auf. Deren Nutzungsbedingungen beachten.
