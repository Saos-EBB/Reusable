/*
 * Konstruktoren verketten und Eingaben im Setter prüfen
 * Wozu:      Eine Klasse soll sich auf mehrere Arten erzeugen lassen (nur Name, Name + Geschlecht, alles),
 *            ohne dass die Prüfung der Eingaben mehrfach dasteht oder umgangen werden kann.
 * Ablauf:    1. Kurze Konstruktoren rufen mit ": this(...)" den Hauptkonstruktor auf und füllen
 *               Vorgabewerte ein.
 *            2. Nur der Hauptkonstruktor enthält Logik.
 *            3. Er weist über die Properties zu; deren set-Zweig trimmt, prüft per Regex und wirft
 *               eine eigene Ausnahme.
 *            4. Optionale Angaben: Vorgabewert (Gender.Other) bzw. nullable Typ (DateOnly?).
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/Person.java, Address.java, Gender.java
 * Braucht:   .NET 8 (C# 12)
 * Starten:   dotnet new console -o demo && cp konstruktor-verkettung-und-pruefende-setter.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Text.RegularExpressions;

var minimal = new Person("  Anna-Lena ", "Müller");
Check(minimal.Name == "Anna-Lena Müller", "getrimmt, Bindestrich erlaubt");
Check(minimal.Gender == Gender.Other && minimal.BirthDate is null, "Vorgabewerte");

var full = new Person("René", "O'Neil", Gender.Man, new DateOnly(1990, 5, 17));
Check(full.Gender == Gender.Man, "alle Angaben");

Check(Rejects(() => new Person("R2D2", "Müller")), "Ziffern abgelehnt, auch im kurzen Konstruktor");
Check(Rejects(() => new Person("   ", "Müller")), "nur Leerzeichen abgelehnt");
Check(Rejects(() => new Person(null!, "Müller")), "null abgelehnt");
Check(Rejects(() => minimal.LastName = "-Meier"), "Setter prüft wie der Konstruktor");
Check(minimal.Name == "Anna-Lena Müller", "nach abgelehntem Setter unverändert");
Console.WriteLine($"{minimal}\n{full}\nok");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

static bool Rejects(Func<object> action)
{
    try { action(); return false; }
    catch (InvalidPersonNameException) { return true; }
}

public enum Gender { Man, Woman, Other }

public sealed class InvalidPersonNameException(string message) : ArgumentException(message);

// sealed: Die Properties werden im Konstruktor benutzt. Ohne sealed könnte eine Unterklasse sie
// überschreiben (wenn sie virtual wären) und ihr Code liefe vor ihrem eigenen Konstruktor.
public sealed class Person
{
    // Das Original prüfte mit ^[a-zA-Z ÄäÖöÜüß]+$: das weist "Anna-Lena", "O'Neil" und "René" ab.
    // \p{L} = jeder Buchstabe; Trenner nur ZWISCHEN Buchstaben. \z statt $, weil $ auch vor einem
    // abschließenden Zeilenumbruch passt.
    private static readonly Regex NamePattern = new(@"^\p{L}+(?:[ '-]\p{L}+)*\z", RegexOptions.Compiled);

    // Feld + Property mit Rumpf statt Auto-Property, weil der Setter Logik hat.
    private string _firstName = "";
    private string _lastName = "";

    // Verkettung: ": this(...)" läuft VOR dem eigenen Rumpf. Die kurzen Konstruktoren haben einen
    // leeren Rumpf, so kann keiner die Prüfung vergessen.
    public Person(string firstName, string lastName) : this(firstName, lastName, Gender.Other, null) { }

    public Person(string firstName, string lastName, Gender gender) : this(firstName, lastName, gender, null) { }

    public Person(string firstName, string lastName, Gender gender, DateOnly? birthDate)
    {
        FirstName = firstName;  // über die Property: die Prüfung steht nur einmal
        LastName = lastName;
        Gender = gender;
        BirthDate = birthDate;
    }
    // Idiomatische Alternative zu den beiden kurzen Konstruktoren: EIN Konstruktor mit optionalen
    // Parametern (Gender gender = Gender.Other, DateOnly? birthDate = null).

    public string FirstName
    {
        get => _firstName;
        set => _firstName = ValidName(value, "Vorname");
    }

    public string LastName
    {
        get => _lastName;
        set => _lastName = ValidName(value, "Nachname");
    }

    public Gender Gender { get; }
    public DateOnly? BirthDate { get; }
    public string Name => $"{_firstName} {_lastName}";

    private static string ValidName(string? raw, string label)
    {
        if (raw is null) throw new InvalidPersonNameException($"{label} fehlt");
        var name = raw.Trim();  // erst trimmen, dann prüfen; das Original prüfte vorher, "   " ging durch
        if (!NamePattern.IsMatch(name)) throw new InvalidPersonNameException($"Ungültiger {label}: '{raw}'");
        return name;
    }

    // {x,-6} = linksbündig auf 6 Zeichen, ergibt Spalten.
    public override string ToString() =>
        $"{Gender,-6} | {Name,-16} | Geb: {BirthDate?.ToString("yyyy-MM-dd") ?? "k.A."}";
}
