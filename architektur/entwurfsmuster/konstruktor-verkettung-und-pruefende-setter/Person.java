/*
 * Konstruktoren verketten und Eingaben im Setter prüfen
 * Wozu:      Eine Klasse soll sich auf mehrere Arten erzeugen lassen (nur Name, Name + Geschlecht, alles),
 *            ohne dass die Prüfung der Eingaben mehrfach dasteht oder umgangen werden kann.
 * Ablauf:    1. Kurze Konstruktoren rufen mit this(...) den Hauptkonstruktor auf und füllen Vorgabewerte ein.
 *            2. Nur der Hauptkonstruktor enthält Logik.
 *            3. Er setzt die Namen über dieselbe Prüfroutine wie die Setter (trim, Regex, eigene Ausnahme).
 *            4. Optionale Angaben bekommen Vorgabewerte statt null (Gender.OTHER, Optional, leerer Text).
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/Person.java, Address.java, Gender.java
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out Person.java && java -cp /tmp/out Person
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> Person.java && java -cp <tmp> Person
 */
import java.time.LocalDate;
import java.util.Optional;
import java.util.regex.Pattern;

public class Person {

    enum Gender { MAN, WOMAN, OTHER }

    // Unchecked (RuntimeException): ein ungültiger Name ist ein Aufruferfehler; die Bedienschicht
    // fängt ihn dort, wo sie neu nachfragen kann.
    static class InvalidPersonNameException extends RuntimeException {
        InvalidPersonNameException(String message) { super(message); }
    }

    // Das Original prüfte mit ^[a-zA-Z ÄäÖöÜüß]+$: das weist "Anna-Lena", "O'Neil" und "René" ab.
    // \p{L} = jeder Buchstabe in jeder Schrift; Trenner nur ZWISCHEN Buchstaben erlaubt.
    // Als Konstante kompiliert, weil String.matches() das Muster bei jedem Aufruf neu übersetzt.
    private static final Pattern NAME = Pattern.compile("\\p{L}+(?:[ '-]\\p{L}+)*");

    private String firstName;
    private String lastName;
    private final Gender gender;
    private final LocalDate birthDate;  // darf fehlen, siehe getBirthDate()

    // Verkettung: this(...) muss die ERSTE Anweisung sein. Die kurzen Konstruktoren enthalten
    // nichts außer Vorgabewerten, so kann keiner von ihnen die Prüfung vergessen.
    public Person(String firstName, String lastName) {
        this(firstName, lastName, Gender.OTHER, null);
    }

    public Person(String firstName, String lastName, Gender gender) {
        this(firstName, lastName, gender, null);
    }

    public Person(String firstName, String lastName, Gender gender, LocalDate birthDate) {
        // Fallstrick: Das Original rief hier die öffentlichen Setter auf. Überschreibt eine Unterklasse
        // so einen Setter, läuft ihr Code, BEVOR ihr eigener Konstruktor ihre Felder gesetzt hat.
        // Deshalb liegt die Prüfung in einer privaten statischen Methode, die Konstruktor und Setter teilen.
        this.firstName = validName(firstName, "Vorname");
        this.lastName = validName(lastName, "Nachname");
        this.gender = (gender != null) ? gender : Gender.OTHER;  // Vorgabewert statt null
        this.birthDate = birthDate;
    }

    private static String validName(String raw, String label) {
        if (raw == null) throw new InvalidPersonNameException(label + " fehlt");
        // Erst trimmen, dann prüfen. Das Original prüfte vor dem trim(): "   " ging durch und
        // wurde danach zum leeren Namen.
        String name = raw.trim();
        if (!NAME.matcher(name).matches()) {
            throw new InvalidPersonNameException("Ungültiger " + label + ": '" + raw + "'");
        }
        return name;
    }

    public void setFirstName(String firstName) { this.firstName = validName(firstName, "Vorname"); }
    public void setLastName(String lastName) { this.lastName = validName(lastName, "Nachname"); }

    public String getName() { return firstName + " " + lastName; }
    public Gender getGender() { return gender; }
    // Optional als Rückgabetyp zeigt dem Aufrufer, dass der Wert fehlen kann (nicht als Feldtyp verwenden).
    public Optional<LocalDate> getBirthDate() { return Optional.ofNullable(birthDate); }

    @Override
    public String toString() {
        // %-6s = linksbündig auf 6 Zeichen aufgefüllt, ergibt Spalten in der Konsolenausgabe.
        return String.format("%-6s | %-12s | Geb: %s", gender, getName(),
                getBirthDate().map(LocalDate::toString).orElse("k.A."));
    }

    /** Zweites Beispiel aus dem Original: Setter, die null zu leerem Text machen und trimmen. */
    static class Address {
        private String city;

        Address(String city) { this.city = clean(city); }

        private static String clean(String s) { return (s != null) ? s.trim() : ""; }

        void setCity(String city) { this.city = clean(city); }
        String getCity() { return city; }
    }

    public static void main(String[] args) {
        Person minimal = new Person("  Anna-Lena ", "Müller");
        check(minimal.getName().equals("Anna-Lena Müller"), "getrimmt, Bindestrich erlaubt");
        check(minimal.getGender() == Gender.OTHER, "Vorgabewert aus dem kurzen Konstruktor");
        check(minimal.getBirthDate().isEmpty(), "fehlendes Datum ist Optional.empty");

        Person full = new Person("René", "O'Neil", null, LocalDate.of(1990, 5, 17));
        check(full.getGender() == Gender.OTHER, "null wird zum Vorgabewert");

        check(rejects(() -> new Person("R2D2", "Müller")), "Ziffern abgelehnt, auch im kurzen Konstruktor");
        check(rejects(() -> new Person("   ", "Müller")), "nur Leerzeichen abgelehnt");
        check(rejects(() -> new Person(null, "Müller")), "null abgelehnt");
        check(rejects(() -> minimal.setLastName("-Meier")), "Setter prüft genauso wie der Konstruktor");
        check(minimal.getName().equals("Anna-Lena Müller"), "nach abgelehntem Setter unverändert");

        check(new Address(null).getCity().isEmpty() && new Address(" Wien ").getCity().equals("Wien"), "Address");
        System.out.println(minimal + "\n" + full + "\nok");
    }

    private static boolean rejects(Runnable r) {
        try { r.run(); return false; } catch (InvalidPersonNameException e) { return true; }
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}
