/*
 * CSV-Import: eigener RFC-4180-Parser, Zeilenfehler, Probelauf, sicheres Geld-Parsing
 * Wozu:      Jemand pflegt Artikel in Excel und lädt die Datei hoch. Der Import muss mit dem zurechtkommen,
 *            was Excel wirklich schreibt (Semikolon, BOM, Anführungszeichen, Zeilenumbruch in der Zelle,
 *            "1.234,50 €"), muss Fehler mit der Zeilennummer aus Excel melden und darf bei einem einzigen
 *            Fehler nichts schreiben.
 * Ablauf:    1. parseCsv: Zustandsautomat über die Zeichen; Trenner aus der Kopfzeile erkannt.
 *            2. Kopfzeile prüfen: Pflichtspalten da, keine unbekannten Spalten.
 *            3. Jede Zeile in einen Artikel wandeln und mit denselben Regeln prüfen wie das Formular.
 *               Fehler sammeln, nicht beim ersten abbrechen.
 *            4. Doppelte Schlüssel innerhalb der Datei melden.
 *            5. importProducts: zählen, was neu und was geändert würde. Bei Fehlern oder Probelauf hier enden.
 *            6. Sonst alles schreiben; vorhandene Artikel bekommen nur die Spalten, die in der Datei standen.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-csv.ts, shop-admin.service.ts (dort TypeScript);
 *            YourBrand: backend/src/modules/core/shop/shop-csv.ts
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   java CsvImport.java
 * Geprüft:   ja, am 2026-11-15 mit java CsvImport.java
 */
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class CsvImport {

    // ---- 1. Parser ----
    /** line: Nummer wie in Excel. Kopfzeile = 1, eine Zelle mit Zeilenumbruch zählt als EINE Zeile. */
    record CsvRecord(int line, List<String> cells) {}

    static List<CsvRecord> parseCsv(String text) {
        String src = text.startsWith("﻿") ? text.substring(1) : text;  // BOM von Excels "CSV UTF-8"
        // Deutsches Excel schreibt ";", weil das Komma dort Dezimaltrenner ist. Die Kopfzeile verrät es.
        String firstLine = src.split("\r?\n", 2)[0];
        char delimiter = firstLine.chars().filter(c -> c == ';').count() > firstLine.chars().filter(c -> c == ',').count() ? ';' : ',';

        List<CsvRecord> records = new ArrayList<>();
        List<String> cells = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean quoted = false;
        int line = 1;
        for (int i = 0; i < src.length(); i++) {
            char c = src.charAt(i);
            boolean nextIsQuote = i + 1 < src.length() && src.charAt(i + 1) == '"';
            if (quoted) {
                // Innerhalb von Anführungszeichen ist alles Text, auch Trenner und Zeilenumbruch. Einzige
                // Ausnahme: "" steht für ein einzelnes Anführungszeichen.
                if (c == '"' && nextIsQuote) {
                    field.append('"');
                    i++;
                } else if (c == '"') quoted = false;
                else field.append(c);
            } else if (c == '"' && field.isEmpty()) quoted = true;  // nur am Feldanfang; in 3,5" Diskette bleibt es Text
            else if (c == delimiter) {
                cells.add(field.toString());
                field.setLength(0);
            } else if (c == '\n' || c == '\r') {
                if (c == '\r' && i + 1 < src.length() && src.charAt(i + 1) == '\n') i++;  // CRLF ist EIN Zeilenende
                cells.add(field.toString());
                field.setLength(0);
                records.add(new CsvRecord(line++, cells));
                cells = new ArrayList<>();
            } else field.append(c);
        }
        if (quoted) throw new IllegalArgumentException("Anführungszeichen in Zeile " + line + " nicht geschlossen");
        if (!field.isEmpty() || !cells.isEmpty()) {  // letzte Zeile ohne Zeilenende am Dateischluss
            cells.add(field.toString());
            records.add(new CsvRecord(line, cells));
        }
        // Excel hängt gern Zeilen aus lauter Trennern an (";;;"). Erst jetzt filtern, damit die Nummern stimmen.
        records.removeIf(r -> r.cells().stream().allMatch(String::isBlank));
        return records;
    }

    // ---- Geldbetrag ----
    private static final Pattern AMOUNT = Pattern.compile("([0-9]+)(?:\\.([0-9]{1,2}))?");

    /** "39,90", "39.90", "1.234,50 €", "1,234.50" -> Cent. null, wenn keine oder keine eindeutige Zahl. */
    static Long parsePriceCents(String raw) {
        // \s kennt in Java das geschützte Leerzeichen (U+00A0) nicht, das Excel vor "€" setzt: eigens nennen.
        String s = raw.replaceAll("[\\s\\u00A0€]", "");
        if (s.matches(".*,[0-9]{1,2}")) s = s.replace(".", "").replaceFirst(",", ".");  // deutsch: Punkt = Tausender
        else if (s.contains(",") && !s.contains(".")) return null;  // "12,345": 12,35 € oder 12.345 €? Nicht raten.
        else s = s.replace(",", "");  // englisch: Komma = Tausender
        Matcher m = AMOUNT.matcher(s);
        if (!m.matches() || m.group(1).length() > 15) return null;
        // Aus Ziffern rechnen, nicht Math.round(Double.parseDouble(s) * 100): 4.35 * 100 ist 434.99999999999994.
        String decimals = m.group(2) == null ? "" : m.group(2);
        return Long.parseLong(m.group(1)) * 100 + Long.parseLong((decimals + "00").substring(0, 2));
    }

    static Boolean parseBool(String raw) {
        return switch (raw.strip().toLowerCase(Locale.ROOT)) {
            case "1", "true", "ja", "yes", "x" -> true;
            case "0", "false", "nein", "no" -> false;
            default -> null;
        };
    }

    // ---- 2.-4. Zeilen zu geprüften Artikeln ----
    /** stock == null heißt unbegrenzt. */
    record Product(String sku, String title, long priceCents, Integer stock, boolean active) {}

    /** Die Regeln für EINEN Artikel. Formular und Import rufen dieselbe Methode. */
    static List<String> validate(Product p) {
        List<String> problems = new ArrayList<>();
        if (!p.sku().matches("[A-Za-z0-9_-]{1,40}")) problems.add("sku: 1-40 Zeichen aus A-Z, 0-9, - und _");
        if (p.title().isEmpty() || p.title().length() > 200) problems.add("title: 1-200 Zeichen");
        if (p.priceCents() <= 0) problems.add("price: muss größer als 0 sein");
        if (p.stock() != null && p.stock() < 0) problems.add("stock: ganze Zahl ab 0 oder leer");
        return problems;
    }

    static final List<String> REQUIRED = List.of("sku", "title", "price");
    static final Set<String> KNOWN = Set.of("sku", "title", "price", "stock", "active");
    static final int MAX_ROWS = 2000;

    record RowError(int line, String message) {}

    /** columns: Spalten der Kopfzeile. Beim Aktualisieren werden nur diese überschrieben. */
    record Parsed(List<Product> products, List<RowError> errors, List<String> columns) {
        static Parsed failed(String message, List<String> columns) {
            return new Parsed(List.of(), List.of(new RowError(1, message)), columns);
        }
    }

    static Parsed csvToProducts(String text) {
        List<CsvRecord> records;
        try {
            records = parseCsv(text);
        } catch (IllegalArgumentException e) {
            return Parsed.failed(e.getMessage(), List.of());
        }
        if (records.isEmpty()) return Parsed.failed("Datei ist leer", List.of());

        List<String> header = records.get(0).cells().stream().map(h -> h.strip().toLowerCase(Locale.ROOT)).toList();
        List<String> missing = REQUIRED.stream().filter(c -> !header.contains(c)).toList();
        if (!missing.isEmpty()) return Parsed.failed("Spalten fehlen: " + String.join(", ", missing), header);
        // Unbekannte Spalten ablehnen statt ignorieren: "preis" statt "price" fiele sonst erst spät auf.
        List<String> unknown = header.stream().filter(h -> !h.isEmpty() && !KNOWN.contains(h)).toList();
        if (!unknown.isEmpty()) return Parsed.failed("Unbekannte Spalten: " + String.join(", ", unknown), header);
        if (records.size() - 1 > MAX_ROWS) return Parsed.failed("Höchstens " + MAX_ROWS + " Zeilen pro Import", header);

        List<Product> products = new ArrayList<>();
        List<RowError> errors = new ArrayList<>();
        Map<String, Integer> firstSeen = new HashMap<>();
        for (CsvRecord record : records.subList(1, records.size())) {
            int line = record.line();
            List<String> cells = record.cells();
            // Mehr Felder als Spalten heißt fast immer: Trenner im Text ohne Anführungszeichen. Dann ist
            // alles dahinter verrutscht.
            if (cells.size() > header.size() && !cells.subList(header.size(), cells.size()).stream().allMatch(String::isBlank)) {
                errors.add(new RowError(line, "Mehr Felder als Spalten: Trennzeichen im Text in Anführungszeichen setzen"));
                continue;
            }
            String priceText = cell(header, cells, "price");
            Long price = parsePriceCents(priceText);
            if (price == null) {
                errors.add(new RowError(line, "Preis „" + priceText + "“ ist keine eindeutige Zahl"));
                continue;
            }
            String activeText = cell(header, cells, "active");
            Boolean active = activeText.isEmpty() ? Boolean.TRUE : parseBool(activeText);
            if (active == null) {
                errors.add(new RowError(line, "active „" + activeText + "“: ja/nein erwartet"));
                continue;
            }
            String stockText = cell(header, cells, "stock");
            if (!stockText.isEmpty() && !stockText.matches("[0-9]{1,9}")) {  // vor parseInt prüfen statt die Exception zu fangen
                errors.add(new RowError(line, "stock: ganze Zahl ab 0 oder leer"));
                continue;
            }
            Product product = new Product(cell(header, cells, "sku"), cell(header, cells, "title"), price,
                stockText.isEmpty() ? null : Integer.valueOf(stockText), active);
            List<String> problems = validate(product);
            if (!problems.isEmpty()) {
                errors.add(new RowError(line, String.join("; ", problems)));
                continue;
            }
            Integer earlier = firstSeen.putIfAbsent(product.sku(), line);
            if (earlier != null) {
                errors.add(new RowError(line, "SKU " + product.sku() + " steht schon in Zeile " + earlier));
                continue;
            }
            products.add(product);
        }
        return new Parsed(products, errors, header);
    }

    /** Feld einer Spalte; fehlt die Spalte oder ist die Zeile zu kurz, leer. */
    private static String cell(List<String> header, List<String> cells, String column) {
        int index = header.indexOf(column);
        return index >= 0 && index < cells.size() ? cells.get(index).strip() : "";
    }

    // ---- 5.-6. Import: alles oder nichts, optional nur als Probelauf ----
    record ImportResult(int created, int updated, List<RowError> errors, boolean written) {}

    /** store steht für die Datenbanktabelle (Schlüssel: sku). */
    static ImportResult importProducts(Map<String, Product> store, String csv, boolean dryRun) {
        Parsed parsed = csvToProducts(csv);
        int updated = (int) parsed.products().stream().filter(p -> store.containsKey(p.sku())).count();
        int created = parsed.products().size() - updated;
        // Der Probelauf läuft durch denselben Code wie der echte Import und biegt erst hier ab.
        if (!parsed.errors().isEmpty() || dryRun || parsed.products().isEmpty()) {
            return new ImportResult(created, updated, parsed.errors(), false);
        }
        List<String> columns = parsed.columns();
        for (Product p : parsed.products()) {
            // Nur Spalten überschreiben, die in der Datei standen. Eine Preisliste "sku;title;price" darf den
            // Lagerbestand nicht zurücksetzen.
            store.merge(p.sku(), p, (old, neu) -> new Product(old.sku(),
                columns.contains("title") ? neu.title() : old.title(),
                columns.contains("price") ? neu.priceCents() : old.priceCents(),
                columns.contains("stock") ? neu.stock() : old.stock(),
                columns.contains("active") ? neu.active() : old.active()));
        }
        return new ImportResult(created, updated, parsed.errors(), true);
    }

    // ---- Demo ----
    public static void main(String[] args) {
        List<CsvRecord> parsed = parseCsv("﻿a;b\r\n\"x;1\";\"sagt \"\"hi\"\"\"\r\n;;\r\n\"zwei\nZeilen\";3,5\" Diskette");
        check(parsed.equals(List.of(
            new CsvRecord(1, List.of("a", "b")),
            new CsvRecord(2, List.of("x;1", "sagt \"hi\"")),
            new CsvRecord(4, List.of("zwei\nZeilen", "3,5\" Diskette")))));  // Zeile 3 (";;") fehlt, die Nummern bleiben
        check(parseCsv("a,b\n1,2\n").get(1).cells().equals(List.of("1", "2")));
        check(csvToProducts("a;b\n\"offen;1\n2;3").errors().get(0).message().contains("Zeile 2 nicht geschlossen"));

        Map<String, Long> prices = new HashMap<>(Map.of("39,90", 3990L, "39.90", 3990L, "1.234,50 €", 123450L,
            "1,234.50", 123450L, "4,35", 435L, "12", 1200L, "7,5", 750L));
        prices.forEach((raw, cents) -> check(cents.equals(parsePriceCents(raw))));
        for (String raw : List.of("12,345", "1.234", "abc", "", "-5")) check(parsePriceCents(raw) == null);

        Map<String, Product> store = new HashMap<>(Map.of("A-1", new Product("A-1", "Alt", 1000, 7, false)));

        // Datei mit Fehlern: alle Fehler auf einmal, mit Excel-Zeilennummern, und nichts wird geschrieben.
        String broken = String.join("\r\n", "sku;title;price", "A-1;Mütze;12,50", ";;", "B-2;Schal;12,345", "A-1;Mütze doppelt;9", "C-3;a;b;1;2");
        ImportResult failed = importProducts(store, broken, false);
        check(!failed.written());
        check(failed.errors().stream().map(RowError::line).toList().equals(List.of(4, 5, 6)));
        check(failed.errors().get(1).message().contains("schon in Zeile 2"));
        check(store.get("A-1").title().equals("Alt"));

        String good = "sku;title;price\r\nA-1;\"Mütze; rot\";12,50\r\nB-2;Schal;1.234,50 €\r\n";
        check(importProducts(store, good, true).equals(new ImportResult(1, 1, List.of(), false)));  // Probelauf
        check(store.size() == 1);

        check(importProducts(store, good, false).written());
        // Vorhandener Artikel: Titel und Preis aus der Datei, Bestand und active unangetastet.
        check(store.get("A-1").equals(new Product("A-1", "Mütze; rot", 1250, 7, false)));
        check(store.get("B-2").equals(new Product("B-2", "Schal", 123450, null, true)));

        check(csvToProducts("sku;titel;price\nA;b;1").errors().get(0).message().contains("Spalten fehlen: title"));
        check(csvToProducts("sku;title;price;farbe\nA;b;1;rot").errors().get(0).message().contains("Unbekannte Spalten: farbe"));
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}
