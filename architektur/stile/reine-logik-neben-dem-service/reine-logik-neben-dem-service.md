# Reine Logik in eigener Datei, Service sammelt nur Fakten

```
Wozu:      Geschäftsregeln sollen ohne Datenbank und ohne Framework testbar und an einer Stelle lesbar
           sein. Die Regel ist eine reine Funktion in einer eigenen Datei, der Service daneben
           beschafft nur ihre Eingaben.
Ablauf:    1. <thema>.ts: Typen, Standardwerte, reine Funktion (Fakten rein, Ergebnis raus).
           2. <thema>.service.ts: liest Einstellungen, sammelt Fakten per SQL, ruft die Funktion.
           3. <thema>.spec.ts: testet die Funktion direkt mit schlichten Objekten.
Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-risk.ts + shop-risk.service.ts + shop-risk.spec.ts,
           shop-fulfillment.ts (progressError), shop-checkout.service.ts (validateCart),
           docs/architecture.md („Tests“), CLAUDE.md; YourBrand: backend/src/modules/core/shop/
           shop-risk.ts, shop-fulfillment.ts, shop-invoice.ts (+ spec)
Braucht:   nichts Besonderes (im Original NestJS, TypeORM, Jest)
Starten:   siehe reine-logik-neben-dem-service.ts (lauffähige Kleinfassung ohne Framework)
Geprüft:   Text nicht ausführbar; das Beispiel daneben ist geprüft (siehe dessen Kopf)
```

## Problem

Regeln wie „Bestellung anhalten, wenn der Betrag hoch ist oder dieselbe Karte bei mehreren Konten
auftaucht“ landen leicht mitten in einer Service-Methode zwischen SQL, Transaktionen und Mailversand.
Dann lässt sich die Regel nur testen, indem man Datenbank und Framework hochfährt oder alles mockt,
und wer wissen will, was genau gilt, muss sie aus dem Ablaufcode herauslesen.

## Lösung

Zwei Dateien nebeneinander, mit klarer Arbeitsteilung:

- **Die reine Datei** (`shop-risk.ts`) hat keine Imports aus Framework oder Datenbank. Sie enthält
  einen Typ für die Fakten, die Standard-Schwellen und eine Funktion
  `holdReasons(facts, thresholds): HoldReason[]`. Gleiche Eingabe, gleiches Ergebnis; keine Uhr, kein
  Zufall, kein I/O.
- **Der Service** (`shop-risk.service.ts`) kennt die Regeln nicht. Er liest die Schwellen aus den
  Systemeinstellungen (mit dem Standardwert als Rückfall), sammelt die Fakten in einer SQL-Abfrage
  und reicht beides an die Funktion.

Dasselbe Schema trägt in beiden Projekten auch Rechnungsmathematik, CSV-Import, Warenkorbprüfung und
Versandfortschritt.

## Aufbau

```
modules/core/shop/
├── shop-risk.ts            # RISK_DEFAULTS, RiskFacts, holdReasons()      rein, keine Imports
├── shop-risk.service.ts    # thresholds(): Einstellungen; facts(): SQL    nur Beschaffung
├── shop-risk.spec.ts       # holdReasons({...calm, totalCents: 15000}, t) ohne DB, ohne Nest
├── shop-fulfillment.ts     # progressError(current, next)                 rein
├── shop-invoice.ts         # Summen, Steuer, Nummernformat                rein
└── shop-csv.ts             # parseCsv, csvToProducts                      rein
```

```
            ┌──────────────── Service ────────────────┐
Einstellungen ──► thresholds() ─┐
                                ├──► holdReasons(facts, thresholds) ──► ['amount_high', …]
Datenbank ──────► facts() ──────┘        reine Funktion                 leer = annehmen
```

Kniffe aus den Quellen:

- **Schwellen-Typ aus dem Defaults-Objekt ableiten:** `type RiskThresholds = { [K in keyof typeof
  RISK_DEFAULTS]: number }`. Die Schlüssel stehen nur einmal da und sind zugleich die Namen der
  Systemeinstellungen.
- **Gründe statt ja/nein:** Die Funktion gibt eine Liste zurück, leer heißt annehmen. Der Mensch, der
  eine angehaltene Bestellung prüft, sieht den Grund, und jeder Test prüft genau eine Regel.
- **Alle Fakten in einer Abfrage** mit Unterabfragen: ein Roundtrip, ein konsistenter Stand.
- **Gäste über `lower(buyer_email)` zuordnen**, sonst wäre jeder Gast bei jeder Bestellung „neu“.
- Die Zeit ist ein Faktum: „Bestellungen der letzten Stunde“ zählt die Datenbank (`now() - interval`);
  die reine Funktion bekommt nur die Zahl.
- Im Test: ein unauffälliger Grundfall, pro Test eine Abweichung per Spread (`{ ...calm, x: … }`).

## Wann sinnvoll

- Die Regel hat mehrere Bedingungen oder Schwellen und ändert sich öfter als der Ablauf drumherum.
- Die Regel soll ohne Infrastruktur getestet werden (Grenzwerte, Kombinationen).
- Dieselbe Logik wird an mehreren Stellen gebraucht (Service, Skript, Vorschau im Admin).
- Berechnungen mit rechtlicher Bedeutung (Rechnungssummen, Steuer), die man einzeln nachweisen will.

## Wann nicht

- Die „Regel“ ist eine einzige Bedingung, die genauso gut im `WHERE` der Abfrage steht.
- Die Entscheidung braucht während der Auswertung weitere Abfragen, je nach Zwischenergebnis. Dann
  entweder alle Fakten vorab holen (teuer) oder die Logik im Service lassen.
- Die Bedingung muss unter Rennen halten (Lagerbestand, Statuswechsel): das gehört als Bedingung ins
  SQL (`UPDATE … WHERE status = …`), nicht in eine Funktion, die auf einem gelesenen Stand rechnet.

## Nachteile

- Der Service holt immer **alle** Fakten, auch wenn die erste Regel schon greift.
- Zwei Dateien statt einer; die Fakten-Struktur ist eine zusätzliche Schnittstelle, die bei jeder
  neuen Regel mitwächst (Typ, SQL und Funktion müssen zusammenpassen).
- Ob die SQL-Abfrage die Fakten richtig zählt, prüft der Test der reinen Funktion nicht. Dafür braucht
  es weiterhin einen Integrationstest gegen eine echte Datenbank.
- Zwischen Lesen der Fakten und Handeln kann sich der Stand ändern; die Funktion sieht eine Momentaufnahme.

## Herkunft

- **shop00:** `CLAUDE.md`: „Pure logic lives in plain files next to the services (`shop-risk.ts`,
  `shop-invoice.ts`, `shop-csv.ts`, `shop-fulfillment.ts`) and has its own specs.“ `docs/architecture.md`
  („Tests“): reine Funktionen werden direkt getestet, Services mit gemockter `DataSource`. Der
  Kommentar in `shop-risk.ts`: „Risiko-Regeln ohne DB: Fakten rein, Gründe fürs Anhalten raus. Leer =
  das System nimmt an.“ Die Konvention ist dokumentiert; ein ausdrücklicher Grund außer der
  Testbarkeit steht nicht dabei.
- **YourBrand:** gleicher Aufbau in `backend/src/modules/core/shop/`; `backend/docs/architecture.md`
  listet die „reinen Funktionen ohne DB getestet“ auf. Grund darüber hinaus nicht dokumentiert.
