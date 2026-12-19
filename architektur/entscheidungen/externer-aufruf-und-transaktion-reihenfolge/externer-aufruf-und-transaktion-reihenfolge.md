# Reihenfolge: prüfen, extern abbuchen, dann transaktional festschreiben, dann Job

```
Wozu:      Eine Aktion bewegt Geld bei einem externen Dienst UND ändert die eigene Datenbank. Beides zusammen
           ist nie atomar. Die feste Reihenfolge sorgt dafür, dass jeder Abbruchpunkt einen Zustand hinterlässt,
           den man erkennen und nachholen kann.
Ablauf:    1. Billige Prüfungen: Status passt? Bestand reicht? (noch kein Geld bewegt)
           2. Externer Aufruf mit Idempotency-Key. Fehler: Status bleibt, Fehler-Event schreiben, 502.
           3. Eine DB-Transaktion: guarded UPDATE + Event + Bestandsabzug.
           4. Nach dem Commit: Folge-Job einreihen (Rechnung). Scheitert das, nur loggen.
Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-orders-admin.service.ts (decide),
           shop-fulfillment.service.ts, shop-intake.service.ts (autoApprove), shop-invoice.service.ts (enqueue)
Braucht:   im Original PostgreSQL, stripe, BullMQ; das Beispiel daneben braucht nichts
Starten:   node externer-aufruf-und-transaktion-reihenfolge.ts   (Beispiel daneben)
Geprüft:   ja, am 2026-11-15 mit node externer-aufruf-und-transaktion-reihenfolge.ts (das Beispiel, mit
           Fakes für Zahlung, Datenbank und Queue; dieser Text ist Erklärung)
```

## Problem

"Bestellung annehmen" heißt: reservierten Betrag beim Zahlungsdienst abbuchen, Status setzen, Ereignis
protokollieren, Bestand abziehen, Rechnung erzeugen. Der Zahlungsdienst nimmt an keiner DB-Transaktion teil.
Egal in welcher Reihenfolge: zwischen zwei Schritten kann der Prozess sterben. Die Frage ist nur, welcher
halbe Zustand der harmloseste ist.

## Lösung

| Schritt | Scheitert er, dann … |
|---|---|
| 1. Prüfen (Status, Bestand) | nichts passiert, 409 |
| 2. Extern abbuchen (Idempotency-Key `approve-<id>`) | Status unverändert, Event `payment_error`, 502. Erneut klicken ist sicher. |
| 3. Transaktion: `UPDATE … WHERE status = <erwartet>`, Event, Bestand | Geld ist weg, Status alt. Wiederholen: Schritt 2 ist dank Key ein No-op, Schritt 3 läuft nach. |
| 4. Job einreihen (außerhalb der Transaktion) | nur Log. Ein Mensch kann die Rechnung im Admin nachholen. |

Regeln, die daraus folgen:

- **Nach dem Abbuchen darf in der Transaktion nichts mehr fachlich scheitern.** Der Bestandsabzug geht deshalb
  nie unter 0 und wirft nicht; ein Engpass (zwei Käufer, letztes Stück) wird protokolliert, ein Mensch klärt ihn.
  Die Prüfung, die werfen darf, steht in Schritt 1, vor dem Geld.
- **Guarded UPDATE** (`WHERE status = 'held'`): von zwei gleichzeitigen Entscheidungen gewinnt eine, die andere
  bekommt 409. Der Idempotency-Key verhindert, dass dabei doppelt abgebucht wird.
- **Der Job gehört hinter den Commit.** In der Transaktion eingereiht, könnte der Worker loslaufen, bevor die
  Daten sichtbar sind, oder ein Queue-Fehler würde die schon bezahlte Annahme zurückrollen.
- **Automatische Annahme** nutzt denselben Weg. Schlägt sie fehl, wird nach Fehlertyp in "angehalten" mit Grund
  überführt (`capture_failed`, `out_of_stock`, `system_error`); "schon entschieden" wird still ignoriert.
- Für die Lücke vor Schritt 2 (Prozess stirbt zwischen Zahlungseingang und Entscheidung) fängt im Original ein
  Cron die hängengebliebenen Bestellungen ein.

Gründe laut Kommentaren der Quelle: "Sonst gar nicht erst Geld nehmen" (Prüfung vorab), "Nach dem Abbuchen darf
hier nichts mehr scheitern", "darf die Aktion nie scheitern lassen (Geld ist schon geflossen)" (Job).
Warum extern *vor* der Transaktion statt danach, steht nicht ausdrücklich in der Quelle: Grund nicht dokumentiert.
Naheliegend ist: so behauptet die Datenbank nie "angenommen", ohne dass Geld geflossen ist.

## Aufbau

```
decide(id)
 ├─ 1 SELECT status, payment_ref      → 404 / 409
 │    checkAvailability               → 409 (noch kein Geld)
 ├─ 2 payments.capture(ref, key)      → catch: INSERT event 'payment_error', 502, Status bleibt
 ├─ 3 BEGIN
 │      UPDATE … WHERE status = from  → 0 Zeilen: 409 (jemand war schneller)
 │      INSERT event
 │      takeStock (nie < 0, nie werfen)
 │    COMMIT
 └─ 4 queue.add(invoice)              → catch: nur Log
```

## Wann sinnvoll

- Externer Dienst mit Idempotency-Keys (Zahlung, Versandlabel), dessen Wirkung man nicht zurückrollen kann.
- Der externe Aufruf ist der Schritt, der am ehesten scheitert, und soll bei Fehlern nichts hinterlassen.
- Es gibt einen Menschen oder Cron, der Reste nachzieht (Rechnung nachsenden, Engpass klären).

## Wann nicht

- Der externe Dienst kennt keine Idempotenz: dann ist Wiederholen nach einem Fehler in Schritt 3 nicht sicher.
  Besser zuerst eine Absicht in der DB festhalten (Outbox) und den Aufruf von dort treiben.
- Mehrere externe Dienste hintereinander: das wird eine Saga mit Kompensationen, nicht diese einfache Reihe.
- Der Folgeschritt darf nie verloren gehen und niemand schaut nach: dann Outbox-Tabelle statt "einreihen und loggen".

## Nachteile

- Fenster zwischen Schritt 2 und 3: Geld abgebucht, Status noch alt. Heilt nur durch Wiederholen.
- Der Bestandsabzug schluckt Engpässe. Ohne Blick ins Protokoll bleibt ein überverkaufter Artikel unbemerkt.
- Der Job kann fehlen. Das ist gewollt, braucht aber einen sichtbaren Weg zum Nachholen.
- Die Prüfung in Schritt 1 und der Abzug in Schritt 3 sind nicht atomar; genau deshalb darf Schritt 3 nicht werfen.

## Herkunft

shop00 `backend/src/modules/core/shop/shop-orders-admin.service.ts` (`decide`, `approve`, `reject`,
`approveBySystem`), `shop-fulfillment.service.ts` (`checkAvailability`, `takeStock`), `shop-intake.service.ts`
(`autoApprove`), `shop-invoice.service.ts` (`enqueue`).
