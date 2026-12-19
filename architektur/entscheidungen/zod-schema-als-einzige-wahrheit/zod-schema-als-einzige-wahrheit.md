# Ein zod-Schema als einzige Quelle für Typ, Validierung und Formular, mit Herkunft an jedem Eintrag

```
Wozu:      Die Form der Daten steht an genau einer Stelle. TypeScript-Typ, Laufzeitprüfung, JSON-Schema für
           die LLM-Extraktion und Formularfelder werden daraus abgeleitet. Jeder Eintrag trägt seine Herkunft;
           nur von einem Menschen bestätigte Einträge dürfen in generierte Texte.
Ablauf:    1. Formen als zod-Schemas definieren, Typen per z.infer ableiten (nie von Hand daneben schreiben).
           2. An jeder Grenze (Datei laden, speichern, API-Eingang) mit safeParse prüfen und Fehler als
              "pfad: meldung" zusammenfassen.
           3. Jeder Eintrag bekommt herkunft { methode, zitat, bestaetigtAm }.
           4. Generierung liest nur Einträge mit bestaetigtAm !== null.
Herkunft:  eigenes Projekt (privat): profile/schema.ts, profile/store.ts (parseGedaechtnis), llm/registry.ts (parseRegistry)
Braucht:   zod 4 (geprüft mit 4.6.7)
Starten:   siehe Kopf von zod-schema-als-einzige-wahrheit.ts (Beispiel daneben)
Geprüft:   ja, am 2026-11-15: das Beispiel daneben mit zod 4.6.7 unter Node 22 ausgeführt
           (dieser Text ist Erklärung)
```

## Problem

Ein Werkzeug extrahiert mit einem LLM Lebenslaufdaten aus Dokumenten, legt sie als JSON ab, zeigt sie in
Formularen und schreibt daraus Texte. Ohne gemeinsame Quelle gibt es die Form der Daten dreimal: als
TypeScript-Interface, als Prüfcode und als Formulardefinition. Ein neues Feld heißt drei Änderungen, und eine
wird vergessen. Zweites Problem: was das Modell falsch extrahiert, landet ungeprüft in einem echten Anschreiben.

## Lösung

**Eine Quelle.** Alle Formen sind zod-Schemas, Typen kommen per `z.infer`:

```ts
export const SkillSchema = z.object({ id: z.string().min(1), name: z.string().min(1), herkunft: HerkunftSchema });
export type Skill = z.infer<typeof SkillSchema>;
```

Daraus abgeleitet: Laufzeitprüfung (`safeParse`), Standardwerte (`.default()`), das JSON-Schema für die
Extraktion (`z.toJSONSchema`) und die Auswahllisten der Formulare (die `as const`-Arrays hinter `z.enum`).

**Herkunft an jedem Eintrag** (die "Halluzinationsbremse"):

```ts
herkunft: { methode: 'extrahiert' | 'manuell', dokumentId?, seite?, zitat?, bestaetigtAm: string | null }
```

Ohne `bestaetigtAm` erreicht ein Eintrag nie einen generierten Text. Ein Extraktionsfehler muss erst einen
menschlichen Blick überstehen; das wörtliche `zitat` steht bei der Prüfung neben dem Kandidaten. Von Hand
Eingegebenes gilt sofort als bestätigt.

Kniffe:

- `safeParse` statt `parse`, und die Issues zu einer lesbaren Zeile zusammenfassen
  (`skills.0.name: Too small…; …`). Ein roher zod-Fehler ist für den Menschen vor der Config-Datei unlesbar.
- Feldübergreifende Regeln mit `.refine` (z. B. "Ende nicht vor Beginn", "bei Adapter X ist baseURL Pflicht"),
  mit `path`, damit die Meldung am richtigen Feld hängt.
- Datumsangaben als `YYYY` oder `YYYY-MM`. Lebensläufe nennen selten den Tag, und einen zu erfinden wäre falsch.
  Nebeneffekt: die Strings lassen sich direkt vergleichen.
- Dokument-ID = Anfang des SHA-256 des Inhalts = Dateiname auf der Platte. Weil die ID nur aus Hex-Zeichen
  besteht, kann über sie kein Pfad wie `../` hereinkommen. Das Schema sollte das Muster auch erzwingen.
- Vor dem **Speichern** noch einmal durchs Schema: so kann kein Programmteil eine kaputte Datei schreiben.
- Verschachtelte Objekte mit Standardwerten: in zod 4 `.prefault({})`, damit die inneren Defaults greifen.

Grund laut Kommentar der Quelle: "adding a field is one change, not three" und zur Herkunft: "Without
`bestaetigtAm` an entry never reaches a cover letter: that is the hallucination brake."

## Aufbau

```
                    ┌─▶ z.infer            → TypeScript-Typen
 schema.ts (zod) ───┼─▶ safeParse          → Laden, Speichern, API-Eingang (Fehler: "pfad: meldung")
                    ├─▶ z.toJSONSchema     → Vorgabe für die LLM-Extraktion
                    └─▶ enum-Listen, shape → Formularfelder

 Dokument ─LLM─▶ Eintrag { …, herkunft: { methode: 'extrahiert', zitat, bestaetigtAm: null } }
                    │  Mensch prüft Zitat gegen Eintrag
                    ▼
                 bestaetigtAm = Zeitpunkt ──▶ erst jetzt darf der Eintrag in generierte Texte
```

## Wann sinnvoll

- Daten überqueren Grenzen, denen man nicht traut: Dateien von Hand editiert, LLM-Ausgaben, API-Eingaben.
- Dieselbe Form wird an mehreren Stellen gebraucht (Typ, Prüfung, Formular, Extraktion).
- Maschinell gewonnene Angaben fließen in etwas, das unter eigenem Namen hinausgeht.

## Wann nicht

- Rein interne Datenstrukturen ohne Grenze nach außen: ein TypeScript-Typ genügt.
- Sehr heiße Pfade mit großen Datenmengen: Laufzeitprüfung kostet, dort nur an der Außengrenze prüfen.
- Wenn das Schema von außen vorgegeben ist (OpenAPI, Datenbank): dann von dort generieren statt zod als Quelle.

## Nachteile

- Abhängigkeit von einer Bibliothek im Kern des Datenmodells; große Versionssprünge (zod 3 → 4) ändern die API.
- Abgeleitete Typen sind in Fehlermeldungen und Tooltips schwerer zu lesen als handgeschriebene Interfaces.
- Die Bestätigungspflicht kostet Handarbeit; ohne gute Prüfoberfläche wird blind bestätigt und die Bremse ist wirkungslos.
- Ein geändertes Schema macht alte Dateien ungültig: es braucht ein Versionsfeld und Migrationen.

## Herkunft

JobScout `profile/schema.ts` (Schemas, `HerkunftSchema`, `istBestaetigt`, `manuelleHerkunft`),
`profile/store.ts` (`parseGedaechtnis`, Prüfung vor dem Speichern), `llm/registry.ts` (`parseRegistry`, `.refine`).
Die Ableitung von JSON-Schema und Formularfeldern nennt die Quelle im Kopfkommentar von `schema.ts`; wie das
Beispiel sie zeigt (`z.toJSONSchema`, enum-Listen), ist eine eigene verkleinerte Fassung.
