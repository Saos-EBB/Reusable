# Lese-Kopie fremder Moduldaten per Event statt Fremdschlüssel oder Port

```
Wozu:      Ein Modul braucht Daten, die einem anderen gehören (Anzeigename und Bild aus "profil", Sperren aus
           "moderation"), ohne dessen Schema per Fremdschlüssel, dessen Code per Import oder dessen Dienst per
           Port-Aufruf zu berühren. Es hält eine eigene Kopie, die nur seine Event-Hörer schreiben.
Ablauf:    1. Jedes lesende Modul legt in seinem Schema eigene Tabellen an (personen, sperren), Konto-IDs ohne FK.
           2. Das besitzende Modul sendet nach jeder Änderung den vollen Stand (profil.geaendert,
              moderation.gesperrt/entsperrt), in seiner Transaktion über die Outbox.
           3. Hörer schreiben idempotent: Upsert mit allen Feldern oder Delete. Doppelte Zustellung ist egal.
           4. Sperre als Spiegel mit Spalte bis; aktiv, wenn bis NULL oder in der Zukunft (jede Abfrage prüft das).
           5. Profil 'privat' löscht die Kopie; konto.geloescht löscht eigene Daten und alle Kopien der Person.
           6. Lesen ist ein lokaler LEFT JOIN; fehlt die Kopie, zeigt das Modul "Unbekannt".
Herkunft:  Saos' eigener Code, myWebLib: module/chat/sql/001.sql (personen, sperren, bilder),
           module/chat/src/index.ts, module/board/src/index.ts (autoren, Hörer profil.geaendert),
           module/matching/src/index.ts (kandidaten, sperren), module/profil/src/index.ts (sendet
           profil.geaendert), packages/kernel/src/queue.ts (Outbox, Zustellung mindestens einmal);
           Idee aus Saos' S4-Skelett (Community-Vorlage "kiez")
Braucht:   ein Event-Bus mit Zustellung mindestens einmal (Outbox + Queue); PostgreSQL
Starten:   siehe lese-kopie-per-event-statt-fremdschluessel.test.ts (Hörer, Schema und Test daneben)
Geprüft:   Text nicht ausführbar; Hörer, Schema und Test daneben sind geprüft (siehe Kopf des Tests)
```

## Problem

Ein Brett zeigt zu jedem Beitrag den Namen der Autorin, ein Chat zeigt Name und Bild des Gegenübers, ein
Matching blendet Gesperrte aus. Die Daten gehören aber anderen Modulen: Name und Bild dem Profil, Sperren der
Moderation. Drei naheliegende Wege koppeln die Module eng:

- **Fremdschlüssel** `REFERENCES profil.profile(user_id)`: Das Brett-Schema hängt am Profil-Schema. Migrationen
  müssen in der richtigen Reihenfolge laufen, ein Modul lässt sich nicht abschalten, ein Löschen im Profil
  scheitert oder reißt per `CASCADE` fremde Daten mit. Mit einer DB-Rolle pro Modul braucht das Brett außerdem
  Rechte im fremden Schema.
- **Import** des Profil-Services: Code-Abhängigkeit, Import-Kreise, das Profil-Modul muss geladen sein.
- **Port-Aufruf** pro Anfrage ("gib mir die Namen zu diesen IDs"): jede Brett-Seite wartet auf das Profil, fällt
  es aus, fällt das Brett mit, und eine Liste mit 50 Beiträgen wird zum N+1-Problem oder zu einer Batch-API.

## Lösung

Das lesende Modul hält eine **Lese-Kopie** genau der Felder, die es braucht, und bekommt sie über Events.

| Tabelle im lesenden Modul | Quelle (Event) | Hörer | Wird gelöscht bei |
|---|---|---|---|
| `personen` (Anzeigename, Bild-ID, Sichtbarkeit) | `profil.geaendert` | Upsert aller Felder | `sichtbarkeit = 'privat'`, `konto.geloescht` |
| `sperren` (`user_id`, `bis`) | `moderation.gesperrt` / `entsperrt` | Upsert bzw. Delete | `moderation.entsperrt`, `konto.geloescht` |
| eigene Fachdaten (`beitraege`) | – | – | `konto.geloescht` |

Regeln:

- **Kein FK in ein fremdes Schema.** Konto-IDs sind nackte `uuid`-Spalten. FKs innerhalb des eigenen Schemas
  (Antwort → Beitrag) sind weiter richtig. Den Index auf `user_id` braucht man trotzdem: das Löschen je Konto
  sucht danach.
- **Das Event trägt den vollen Stand**, nicht die Änderung (`{ id, anzeigename, bildMedienId, sichtbarkeit }`
  statt `{ anzeigename: 'neu' }`). Nur so ist der Hörer ein einfacher Upsert, und ein neues Modul kann seine
  Kopie aus dem nächsten Event aufbauen.
- **Idempotent.** Die Zustellung ist "mindestens einmal" (Outbox, Queue je Hörer, Neuversuch nach Fehler). Jeder
  Hörer ist ein `INSERT … ON CONFLICT DO UPDATE` mit allen Feldern oder ein `DELETE`; zweimal ausgeführt ergibt
  das denselben Zustand. Kein Zähler, kein "+1", kein Insert ohne Konfliktregel.
- **Sperre mit `bis`.** Für das Ablaufen einer befristeten Sperre schickt niemand ein Event. Deshalb steht in jeder
  Abfrage `s.bis IS NULL OR s.bis > now()`: unbefristet oder noch nicht abgelaufen. Eine abgelaufene Zeile darf
  liegen bleiben.
- **'privat' heißt löschen.** Darf ein Modul die Person nicht mehr zeigen, braucht es ihren Namen nicht. Die Kopie
  geht weg, ein LEFT JOIN zeigt "Unbekannt". Wird das Profil wieder öffentlich, füllt das nächste Event die Kopie.
  (In myWebLib bleiben 'privat'-Zeilen stehen und jede Abfrage filtert `sichtbarkeit <> 'privat'`; das hält z. B.
  im Chat den Namen bestehender Gegenüber, speichert aber mehr. Wer das will, nimmt 'privat' in den CHECK auf und
  muss den Filter in jeder Abfrage nachziehen.)
- **`konto.geloescht` räumt alles auf**: eigene Daten und jede Kopie, in einer Transaktion. Jedes Modul trägt seine
  Kopien zusätzlich im Datenverzeichnis (DSGVO) ein, sonst fehlen sie in der Auskunft.

## Wann nicht

- **Starke Konsistenz nötig.** Die Kopie hinkt hinterher (Millisekunden bis, bei gestörter Queue, Minuten). Wo ein
  veralteter Wert Schaden anrichtet (Kontostand, Lagerbestand, Berechtigung für eine Zahlung), fragt man den
  Besitzer synchron oder legt die Daten in dasselbe Modul. Für eine Sperre ist das abzuwägen: ein Beitrag, der
  Sekunden nach der Sperre noch durchgeht, ist meist hinnehmbar, eine Zahlung nicht.
- **Beleg zu einem Zeitpunkt.** Eine Rechnung soll den Stand beim Kauf zeigen, nicht den aktuellen. Dort kopiert man
  einmal und aktualisiert nie (siehe Snapshot statt Fremdschlüssel unten); eine Lese-Kopie folgt dagegen jeder
  Änderung.
- **Große oder schnell wechselnde Daten.** Volltexte, Bilder, Live-Standorte: die Kopie wäre teurer als ein Aufruf.
  Kopiert werden IDs und die paar Felder für die Anzeige (Bild-ID statt Bild).
- **Ein Modul, ein Team, ein Schema.** Ohne Modulgrenze ist ein normaler FK einfacher und sicherer.

## Fallstricke

- **Reihenfolge ist nicht garantiert.** Bei einer Queue je Hörer kann ein älteres `profil.geaendert` nach einem
  neueren ankommen (Neuversuch). Wo das stört, schickt der Sender eine Version oder einen Zeitstempel mit und der
  Upsert schreibt nur `WHERE personen.stand < EXCLUDED.stand`. Im Original nicht gebaut.
- **Spätes Event nach dem Löschen.** Kommt ein verzögertes `profil.geaendert` nach `konto.geloescht`, legt der
  Upsert die Kopie wieder an. Abhilfe: das Profil-Modul sendet nach dem Löschen nichts mehr, und ein seltener Job
  gleicht die Kopien mit der Liste der Konten ab.
- **Neues Modul, leere Kopie.** Wird ein Modul später aktiviert, kennt es keine bestehenden Profile, bis jede Person
  ihr Profil ändert. Dann einmal einen Abgleich nachliefern (alle Profile als Event senden).
- **Payload prüfen.** Die Daten kommen aus einem anderen Modul, also wie jede Eingabe validieren (im Original zod im
  Hörer); ein Fehler wirft, die Queue versucht es erneut.

## Siehe auch

- [Typisierter Event-Bus zwischen Modulen](../typisierter-event-bus-zwischen-modulen/) – woher die Typ-Tabelle der
  Events kommt
- [Snapshot statt Fremdschlüssel](../../entscheidungen/snapshot-statt-fremdschluessel/) – Kopie zum Zeitpunkt des
  Kaufs, die sich nie mehr ändert
- [Queue und Cron in Postgres mit pg-boss](../../../backend/queues-jobs/queue-und-cron-in-postgres-pg-boss/) –
  Zustellung mindestens einmal, darum müssen die Hörer idempotent sein
