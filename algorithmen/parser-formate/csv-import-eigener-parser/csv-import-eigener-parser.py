"""
CSV-Import: Trenner erkennen, Zeilenfehler, Probelauf, sicheres Geld-Parsing
Wozu:      Jemand pflegt Artikel in Excel und lädt die Datei hoch. Der Import muss mit dem zurechtkommen, was
           Excel wirklich schreibt (Semikolon, BOM, Anführungszeichen, Zeilenumbruch in der Zelle,
           "1.234,50 €"), muss Fehler mit der Zeilennummer aus Excel melden und darf bei einem einzigen Fehler
           nichts schreiben.
Ablauf:    1. Trenner aus der Kopfzeile erkennen, dann mit dem csv-Modul lesen.
           2. Kopfzeile prüfen: Pflichtspalten da, keine unbekannten Spalten.
           3. Jede Zeile in einen Artikel wandeln und mit denselben Regeln prüfen wie das Formular.
              Fehler sammeln, nicht beim ersten abbrechen.
           4. Doppelte Schlüssel innerhalb der Datei melden.
           5. import_products: zählen, was neu und was geändert würde. Bei Fehlern oder Probelauf hier enden.
           6. Sonst alles schreiben; vorhandene Artikel bekommen nur die Spalten, die in der Datei standen.
Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-csv.ts, shop-admin.service.ts (dort TypeScript mit
           eigenem Parser); YourBrand: backend/src/modules/core/shop/shop-csv.ts
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 csv-import-eigener-parser.py
Geprüft:   ja, am 2026-11-15 mit python3 csv-import-eigener-parser.py

Anders als in den anderen Sprachen gibt es hier keinen eigenen Parser: Pythons csv-Modul kann RFC 4180.
Selbst zu tun bleibt nur, was das Modul nicht weiß: BOM, Trenner, Zeilennummern, Leerzeilen.
"""
import csv
import io
import re
from dataclasses import dataclass, replace


# ---- 1. Lesen ----
def parse_csv(text: str) -> list[tuple[int, list[str]]]:
    """Liefert (Zeilennummer wie in Excel, Felder). Kopfzeile = 1; eine Zelle mit Umbruch zählt als eine Zeile."""
    text = text.removeprefix("﻿")  # BOM von Excels "CSV UTF-8"; beim Lesen aus einer Datei: encoding="utf-8-sig"
    first_line = text.splitlines()[0] if text else ""
    # Deutsches Excel schreibt ";", weil das Komma dort Dezimaltrenner ist. csv.Sniffer rät dafür zu oft falsch.
    delimiter = ";" if first_line.count(";") > first_line.count(",") else ","
    # newline="" ist Pflicht: sonst wandelt Python Zeilenenden um, bevor csv sie sieht, und Umbrüche in Zellen
    # gehen kaputt. Dasselbe gilt für open(..., newline="").
    # strict=True macht ein nie geschlossenes Anführungszeichen zum Fehler statt den Rest zu verschlucken.
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    # enumerate statt reader.line_num: line_num zählt Textzeilen, Excel zählt Datensätze.
    # Leerzeilen (auch ";;;") erst NACH dem Nummerieren weglassen, sonst verrutschen die Nummern.
    return [(number, cells) for number, cells in enumerate(reader, start=1) if any(cell.strip() for cell in cells)]


def parse_price_cents(raw: str) -> int | None:
    """ "39,90", "39.90", "1.234,50 €", "1,234.50" -> Cent. None, wenn keine oder keine eindeutige Zahl."""
    s = re.sub(r"[\s€]", "", raw)  # \s trifft auch das geschützte Leerzeichen, das Excel vor "€" setzt
    if re.search(r",\d{1,2}$", s):
        s = s.replace(".", "").replace(",", ".", 1)  # deutsch: Punkt = Tausender, Komma = Dezimal
    elif "," in s and "." not in s:
        return None  # "12,345": 12,35 € oder 12.345 €? Lieber ablehnen als raten.
    else:
        s = s.replace(",", "")  # englisch: Komma = Tausender
    # [0-9] statt \d: \d trifft in Python auch Ziffern anderer Schriften.
    match = re.fullmatch(r"([0-9]+)(?:\.([0-9]{1,2}))?", s)
    if not match:
        return None
    # Aus Ziffern rechnen, nicht round(float(s) * 100): 4.35 * 100 ist 434.99999999999994.
    return int(match[1]) * 100 + int((match[2] or "").ljust(2, "0"))


def parse_bool(raw: str) -> bool | None:
    s = raw.strip().lower()
    if s in ("1", "true", "ja", "yes", "x"):
        return True
    if s in ("0", "false", "nein", "no"):
        return False
    return None


# ---- 2.-4. Zeilen zu geprüften Artikeln ----
@dataclass(frozen=True)
class Product:
    sku: str
    title: str
    price_cents: int
    stock: int | None = None  # None = unbegrenzt
    active: bool = True


def validate_product(p: Product) -> list[str]:
    """Die Regeln für EINEN Artikel. Formular und Import rufen dieselbe Funktion."""
    problems = []
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", p.sku):
        problems.append("sku: 1-40 Zeichen aus A-Z, 0-9, - und _")
    if not 1 <= len(p.title) <= 200:
        problems.append("title: 1-200 Zeichen")
    if p.price_cents <= 0:
        problems.append("price: muss größer als 0 sein")
    if p.stock is not None and p.stock < 0:
        problems.append("stock: ganze Zahl ab 0 oder leer")
    return problems


REQUIRED = ("sku", "title", "price")
KNOWN = {*REQUIRED, "stock", "active"}
MAX_ROWS = 2000
RowError = tuple[int, str]  # (Zeile, Meldung)


def csv_to_products(text: str) -> tuple[list[Product], list[RowError], list[str]]:
    """Ergebnis: Artikel, Fehler, Spalten der Kopfzeile."""
    try:
        records = parse_csv(text)
    except csv.Error as error:
        return [], [(1, f"Datei nicht lesbar: {error}")], []
    if not records:
        return [], [(1, "Datei ist leer")], []

    header = [h.strip().lower() for h in records[0][1]]
    if missing := [c for c in REQUIRED if c not in header]:
        return [], [(1, f"Spalten fehlen: {', '.join(missing)}")], header
    # Unbekannte Spalten ablehnen statt ignorieren: "preis" statt "price" fiele sonst erst spät auf.
    if unknown := [h for h in header if h and h not in KNOWN]:
        return [], [(1, f"Unbekannte Spalten: {', '.join(unknown)}")], header
    if len(records) - 1 > MAX_ROWS:
        return [], [(1, f"Höchstens {MAX_ROWS} Zeilen pro Import")], header

    products: list[Product] = []
    errors: list[RowError] = []
    first_seen: dict[str, int] = {}
    for line, cells in records[1:]:
        row = dict(zip(header, (c.strip() for c in cells)))  # zip hört bei der kürzeren Liste auf: fehlende Felder fehlen einfach
        # Mehr Felder als Spalten heißt fast immer: Trenner im Text ohne Anführungszeichen. Dann ist alles
        # dahinter verrutscht.
        if any(c.strip() for c in cells[len(header):]):
            errors.append((line, "Mehr Felder als Spalten: Trennzeichen im Text in Anführungszeichen setzen"))
            continue
        price = parse_price_cents(row.get("price", ""))
        if price is None:
            errors.append((line, f"Preis „{row.get('price', '')}“ ist keine eindeutige Zahl"))
            continue
        active = True if not row.get("active") else parse_bool(row["active"])
        if active is None:
            errors.append((line, f"active „{row['active']}“: ja/nein erwartet"))
            continue
        stock_text = row.get("stock", "")
        if stock_text and not re.fullmatch(r"[0-9]+", stock_text):
            errors.append((line, "stock: ganze Zahl ab 0 oder leer"))
            continue
        product = Product(row.get("sku", ""), row.get("title", ""), price, int(stock_text) if stock_text else None, active)
        if problems := validate_product(product):
            errors.append((line, "; ".join(problems)))
            continue
        if product.sku in first_seen:
            errors.append((line, f"SKU {product.sku} steht schon in Zeile {first_seen[product.sku]}"))
            continue
        first_seen[product.sku] = line
        products.append(product)
    return products, errors, header


# ---- 5.-6. Import: alles oder nichts, optional nur als Probelauf ----
FIELD_OF_COLUMN = {"title": "title", "price": "price_cents", "stock": "stock", "active": "active"}


def import_products(store: dict[str, Product], text: str, dry_run: bool) -> dict:
    """store steht für die Datenbanktabelle (Schlüssel: sku)."""
    products, errors, columns = csv_to_products(text)
    updated = sum(p.sku in store for p in products)
    result = {"created": len(products) - updated, "updated": updated, "errors": errors}
    # Der Probelauf läuft durch denselben Code wie der echte Import und biegt erst hier ab.
    if errors or dry_run or not products:
        return result | {"written": False}
    for product in products:
        existing = store.get(product.sku)
        if existing is None:
            store[product.sku] = product
        else:
            # Nur Spalten überschreiben, die in der Datei standen. Eine Preisliste "sku;title;price" darf den
            # Lagerbestand nicht zurücksetzen.
            changes = {FIELD_OF_COLUMN[c]: getattr(product, FIELD_OF_COLUMN[c]) for c in columns if c in FIELD_OF_COLUMN}
            store[product.sku] = replace(existing, **changes)
    return result | {"written": True}


if __name__ == "__main__":
    assert parse_csv('﻿a;b\r\n"x;1";"sagt ""hi"""\r\n;;\r\n"zwei\nZeilen";3,5" Diskette') == [
        (1, ["a", "b"]), (2, ["x;1", 'sagt "hi"']), (4, ["zwei\nZeilen", '3,5" Diskette']),  # Zeile 3 (";;") fehlt
    ]
    assert [cells for _, cells in parse_csv("a,b\n1,2\n")] == [["a", "b"], ["1", "2"]]
    assert csv_to_products('a;b\n"offen;1\n2;3')[1][0][1].startswith("Datei nicht lesbar")

    for raw, cents in [("39,90", 3990), ("39.90", 3990), ("1.234,50 €", 123450), ("1,234.50", 123450), ("4,35", 435),
                       ("12", 1200), ("7,5", 750), ("12,345", None), ("1.234", None), ("abc", None), ("", None), ("-5", None)]:
        assert parse_price_cents(raw) == cents, raw

    store = {"A-1": Product("A-1", "Alt", 1000, 7, False)}

    # Datei mit Fehlern: alle Fehler auf einmal, mit Excel-Zeilennummern, und nichts wird geschrieben.
    broken = "\r\n".join(["sku;title;price", "A-1;Mütze;12,50", ";;", "B-2;Schal;12,345", "A-1;Mütze doppelt;9", "C-3;a;b;1;2"])
    failed = import_products(store, broken, dry_run=False)
    assert failed["written"] is False
    assert [line for line, _ in failed["errors"]] == [4, 5, 6]
    assert "schon in Zeile 2" in failed["errors"][1][1]
    assert store["A-1"].title == "Alt"

    good = 'sku;title;price\r\nA-1;"Mütze; rot";12,50\r\nB-2;Schal;1.234,50 €\r\n'
    assert import_products(store, good, dry_run=True) == {"created": 1, "updated": 1, "errors": [], "written": False}
    assert len(store) == 1

    assert import_products(store, good, dry_run=False)["written"] is True
    # Vorhandener Artikel: Titel und Preis aus der Datei, Bestand und active unangetastet.
    assert store["A-1"] == Product("A-1", "Mütze; rot", 1250, 7, False)
    assert store["B-2"] == Product("B-2", "Schal", 123450, None, True)

    assert "Spalten fehlen: title" in csv_to_products("sku;titel;price\nA;b;1")[1][0][1]
    assert "Unbekannte Spalten: farbe" in csv_to_products("sku;title;price;farbe\nA;b;1;rot")[1][0][1]
    print("ok")
