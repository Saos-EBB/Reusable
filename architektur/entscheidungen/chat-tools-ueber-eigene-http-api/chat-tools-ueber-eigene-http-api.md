# Agent-Tools rufen die eigene HTTP-API auf statt die Bibliotheken direkt

```
Wozu:      Die Werkzeuge eines LLM-Chats sollen dasselbe dürfen und dasselbe prüfen wie ein Klick in der
           Oberfläche. Deshalb rufen sie die HTTP-Routen des eigenen Servers auf und nicht die Bibliotheken dahinter.
Ablauf:    1. Eine Funktion api(path, init) ist die einzige Verbindung der Tools zur Anwendung.
           2. Der Server übergibt eine Fassung, die per HTTP auf localhost ruft; Tests übergeben einen Fake.
           3. Jedes Tool holt Daten über api() und verdichtet das Ergebnis, bevor das Modell es sieht.
Herkunft:  instantJobbot: lib/chat/tools.ts (Kopfkommentar, httpApi), scripts/routes/chat.ts (newSession)
Braucht:   laufender eigener HTTP-Server
Starten:   node chat-tools-ueber-eigene-http-api.ts   (Beispiel daneben)
Geprüft:   ja, am 2026-11-15 mit node chat-tools-ueber-eigene-http-api.ts (das Beispiel; dieser Text ist Erklärung)
```

## Problem

Eine Anwendung hat eine Oberfläche mit HTTP-API und bekommt zusätzlich einen Chat, dessen Modell Werkzeuge
aufrufen darf ("liste Einträge", "starte den Lauf"). Rufen die Werkzeuge die Bibliotheken direkt auf, gibt es
zwei Wege in dieselbe Logik. Alles, was in den Routen sitzt (Sperre "es läuft schon ein Lauf", Eingabeprüfung,
Statusübergänge), müsste für den Chat ein zweites Mal gebaut werden, und irgendwann weichen die beiden Wege ab.

## Lösung

Die Werkzeuge kennen nur eine injizierte Funktion:

```ts
type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
```

- Im Server: `createChatTools(httpApi(origin))`, also echte HTTP-Aufrufe an den eigenen Server.
- Im Test: ein Fake, der pro Pfad feste Daten liefert. Kein Server, kein Modell nötig.

Dazu zwei Gewohnheiten aus der Quelle:

- Kleine Helfer für die Tool-Beschreibung (`tool()`, `str()` mit `enum`), damit die JSON-Schemas nicht jedes
  Mal von Hand geschrieben werden.
- Ergebnisse für das Modell vorverdichten: Kurzform pro Eintrag, feste Obergrenze, lange Texte gekürzt und
  Zählungen schon kombiniert liefern. Ohne die kombinierte Zählung nahm das Modell für "Treffer im Ordner X" die
  Gesamtzahl der Treffer (Kommentar in der Quelle).

Grund laut Kommentar in der Quelle: "so gelten dieselben Sperren, Läufe und Prüfungen wie beim Klick in der UI".

## Aufbau

```
Modell ──tool call──▶ Tool.run(args)
                         │  api('/api/items')            ← injiziert
                         ▼
        Server: httpApi(origin) ──HTTP──▶ eigene Routen (Sperren, Prüfungen) ──▶ Bibliotheken
        Test:   fakeApi(pfad)   ──────▶ feste Daten
```

## Wann sinnvoll

- Es gibt schon eine HTTP-API, die die Oberfläche benutzt, und die Regeln sitzen in den Routen.
- Lang laufende Vorgänge mit Sperre oder Stopp-Knopf, die Chat und Oberfläche gemeinsam sehen sollen.
- Die Tools sollen ohne Server und ohne Modell testbar sein.

## Wann nicht

- Es gibt keine API, oder die Regeln liegen sauber in einer Service-Schicht, die beide Wege ohnehin teilen.
- Das Tool braucht Daten, für die es keine Route gibt. In der Quelle lesen zwei Tools deshalb direkt aus Datei
  (Lebenslauf, Profil) und bekommen diese Leser ebenfalls injiziert.

## Nachteile

- Umweg über HTTP im selben Prozess: Serialisierung und ein Socket pro Aufruf.
- Antworten sind untypisiert (`unknown`), die Tools müssen casten oder prüfen.
- Zeitlimits des HTTP-Clients gelten plötzlich auch intern. Die Quelle nimmt `node:http` statt `fetch`, weil
  `fetch` nach 5 Minuten ohne Antwort-Header abbricht und eine der Routen erst antwortet, wenn sie fertig ist.
- Der Chat kann nur, was die API kann. Neue Fähigkeit heißt: erst eine Route.

## Herkunft

instantJobbot `lib/chat/tools.ts` (Kopfkommentar und `httpApi`), `scripts/routes/chat.ts`
(`newSession(origin)` baut die Tools mit `httpApi(origin)`).
