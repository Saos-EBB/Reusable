# Kaufdaten kopieren statt referenzieren (Aufbewahrungspflicht)

```
Wozu:      Eine Bestellung oder Rechnung muss Jahre später noch genau das zeigen, was gekauft wurde, auch wenn
           der Artikel inzwischen teurer, umbenannt oder gelöscht ist und der Käufer sein Konto gelöscht hat.
Ablauf:    1. Beim Kauf Titel, SKU, Preis und MwSt-Satz in die Bestellposition kopieren.
           2. Käuferdaten in die Bestellung, Verkäuferdaten in die Rechnung kopieren.
           3. Fremdschlüssel bleiben als lose Verweise; pro FK die Löschregel bewusst wählen:
              CASCADE für Kinder, SET NULL für Akteure und Katalog, RESTRICT für Belege.
Herkunft:  eigenes Projekt (privat): backend/migrations/007_shop.sql, backend/src/modules/core/shop/shop-checkout.service.ts,
           backend/docs/shop.md
Braucht:   PostgreSQL (geprüft mit 16)
Starten:   psql -v ON_ERROR_STOP=1 -d <leere_datenbank> -f snapshot-statt-fremdschluessel.sql   (Beispiel daneben)
Geprüft:   ja, am 2026-11-15: das SQL-Beispiel daneben in einer eigenen Datenbank ausgeführt
           (dieser Text ist Erklärung)
```

## Problem

Das normalisierte Schema sagt: Bestellposition verweist auf Artikel, Preis steht am Artikel. Dann ändert eine
Preiserhöhung rückwirkend jede alte Bestellung, und ein gelöschter Artikel reißt entweder die Positionen mit
(`CASCADE`) oder lässt sich nie mehr löschen. Dasselbe beim Käufer: löscht er sein Konto (DSGVO), darf die
Rechnung nicht mit verschwinden, denn sie muss aufbewahrt werden.

## Lösung

Kaufdaten sind **Tatsachen zu einem Zeitpunkt**, keine Sicht auf den aktuellen Katalog. Sie werden kopiert.

| Tabelle | kopiert (Snapshot) | Verweis | Löschregel |
|---|---|---|---|
| Bestellposition | `sku`, `title`, `unit_price_cents`, `vat_rate` | `order_id` | `CASCADE` (Kind der Bestellung) |
| | | `product_id`, `variant_id` | `SET NULL` (Katalog darf sich ändern) |
| Bestellung | Name, E-Mail, Lieferadresse des Käufers | `user_id` | `SET NULL` (Akteur darf verschwinden) |
| Rechnung | Verkäuferdaten (`jsonb`), Betrag, fertiges PDF | `order_id` | `RESTRICT` (Beleg hält die Bestellung fest) |

Kniffe:

- Bei Varianten steht der Name der Option **im Titel-Snapshot** ("Mütze – Schwarz · M"). Die `variant_id` bleibt
  nur als lose Referenz; die Rechnung braucht sie nicht.
- Der Snapshot wird in **derselben Transaktion** wie die Bestellung geschrieben, aus den Werten, mit denen der
  Gesamtbetrag gerechnet wurde. Nicht später "nachkopieren".
- Auch die Verkäuferdaten (Name, Anschrift, Steuernummer) gehören in die Rechnung kopiert: sie ändern sich bei
  Umzug oder Rechtsformwechsel.
- `RESTRICT` an der Rechnung sorgt dafür, dass niemand eine Bestellung mit Beleg löscht. Die Positionen
  dürfen trotzdem per `CASCADE` an der Bestellung hängen: ohne Bestellung gibt es sie nicht.
- Der verbleibende Verweis (`product_id`) ist für Auswertungen und "nochmal kaufen" nützlich, aber nie die
  Quelle für Angezeigtes in Beleg oder Bestellhistorie.

Grund laut Kommentar der Quelle: "Rechnungen müssen 10 Jahre aufbewahrt werden (§ 147 AO): Bestellungen und
Rechnungen hängen nicht per CASCADE am User, Käufer- und Verkäuferdaten werden beim Kauf kopiert." Und an der
Positionstabelle: "spätere Änderungen am Artikel ändern keine Rechnung".

## Aufbau

```
users ◀─ SET NULL ── orders ──────────────▶ kopiert: buyer_name, buyer_email, delivery_address
                       ▲  ▲
            CASCADE ───┘  └─── RESTRICT
        order_items            invoices ──▶ kopiert: seller (jsonb), amount_cents, pdf
         │  kopiert: sku, title, unit_price_cents, vat_rate
         └─ SET NULL ─▶ products / product_variants   (nur loser Verweis)
```

## Wann sinnvoll

- Belege, Verträge, Bestellungen, Protokolle: alles, was einen Zustand zu einem Zeitpunkt festhält.
- Rechtliche Aufbewahrungspflicht trifft auf Löschrechte (Konto löschen, Artikel entfernen).
- Stammdaten ändern sich (Preise, Namen), die Historie soll davon unberührt bleiben.

## Wann nicht

- Daten, die immer aktuell sein sollen (Profilbild neben einem Kommentar): dort ist die Referenz richtig.
- Sehr große kopierte Felder in sehr vielen Zeilen, wenn die Historie niemand braucht.
- Wenn Änderungen nachvollziehbar, aber nicht eingefroren sein sollen: dann versionierte Stammdaten
  (Artikel-Version mit Gültigkeitszeitraum) statt Kopie pro Position.

## Nachteile

- Mehr Speicher und Spalten, die auf den ersten Blick wie verletzte Normalform aussehen. Kommentar im Schema nötig.
- Kopierte personenbezogene Daten bleiben nach dem Löschen des Kontos stehen. Das ist hier gewollt
  (Aufbewahrungspflicht), muss aber in der Datenschutzerklärung stehen und nach Fristablauf gelöscht werden.
- Ein Tippfehler im Artikelnamen bleibt in alten Bestellungen für immer.
- Auswertungen "Umsatz pro Artikel" verlieren gelöschte Artikel aus dem Join; über die kopierte `sku` gruppieren.

## Herkunft

shop00 `backend/migrations/007_shop.sql` (Kopfkommentar, `shop_order_items`, `shop_invoices`),
`backend/src/modules/core/shop/shop-checkout.service.ts` (Positionen mit kopiertem Titel und Preis in der
Transaktion der Bestellung), `backend/docs/shop.md`.
