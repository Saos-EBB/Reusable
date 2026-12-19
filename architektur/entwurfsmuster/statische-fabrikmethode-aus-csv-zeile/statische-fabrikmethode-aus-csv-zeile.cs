/*
 * Objekt aus einer Textzeile bauen (statische Fabrikmethode)
 * Wozu:      Datensätze liegen als Textzeilen vor ("7;Squirtle;Water;44;48"). Das Wissen über das
 *            Format (Trennzeichen, Spaltenreihenfolge, Umwandlung) soll in der Modellklasse stehen;
 *            wer die Datei liest, reicht nur Zeile für Zeile durch.
 * Ablauf:    1. Statische Methode Monster.Parse(line) zerlegt die Zeile am Trennzeichen.
 *            2. Spaltenzahl prüfen, jedes Feld trimmen und umwandeln.
 *            3. Den privaten Konstruktor aufrufen; abgeleitete Werte (HpMax) setzt der Konstruktor.
 *            4. Fehler als FormatException mit der fehlerhaften Zeile melden; dazu TryParse ohne Ausnahme.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Pokemon.java, src/Persistierung/Attack.java (dort read(csvLine))
 * Braucht:   .NET 8 (C# 12)
 * Starten:   dotnet new console -o demo && cp statische-fabrikmethode-aus-csv-zeile.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Linq;

// Der Aufrufer weiß nichts über Spalten: Kopfzeile überspringen, Rest durchreichen.
// Echte Datei: File.ReadLines(path).Skip(1).Where(l => l.Length > 0).Select(Monster.Parse).ToList()
var text = "id;name;type;hp;attack\n7; Squirtle ;Water; 44 ;48\n4;Charmander;Fire;39;52\n";
List<Monster> monsters = text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Skip(1).Select(Monster.Parse).ToList();

var first = monsters[0];
Check(monsters.Count == 2 && first.Id == 7, "zwei Zeilen gelesen");
Check(first.Name == "Squirtle" && first.Hp == 44, "Felder getrimmt und umgewandelt");
first.Damage(10);
Check(first.Hp == 34 && first.HpMax == 44, "HpMax im Konstruktor abgeleitet");
Check(!Monster.TryParse("7;Squirtle;Water", out _), "zu wenige Spalten");
Check(!Monster.TryParse("7;Squirtle;Water;44;48;extra", out _), "zu viele Spalten");
Check(!Monster.TryParse("7;Squirtle;Water;viel;48", out _), "keine Zahl");
Check(!Monster.TryParse("7;Squirtle;Water;44;", out _), "leeres letztes Feld");
var threw = false;
try { Monster.Parse("kaputt"); } catch (FormatException) { threw = true; }
Check(threw, "Parse wirft FormatException");
Console.WriteLine("ok");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

public sealed class Monster
{
    // Das Format ist "CSV" mit Semikolon (so exportiert es ein deutsches Excel).
    private const char Separator = ';';
    private const int Columns = 5;

    public int Id { get; }
    public string Name { get; }
    public string Type { get; }
    public int Hp { get; private set; }
    public int HpMax { get; }
    public int Attack { get; }

    // Privat: Objekte entstehen nur über die Fabrikmethoden (sprechender Name, Platz für Fehlerbehandlung).
    private Monster(int id, string name, string type, int hp, int attack)
    {
        Id = id;
        Name = name;
        Type = type;
        Hp = hp;
        HpMax = hp;  // abgeleitet: steht nicht in der Datei
        Attack = attack;
    }

    public void Damage(int amount) => Hp = Math.Max(0, Hp - amount);

    // .NET-Konvention: ein Paar aus Parse (wirft) und TryParse (liefert bool), wie bei int und DateTime.
    // Die Logik steht nur in TryParse.
    public static Monster Parse(string line) =>
        TryParse(line, out var monster)
            ? monster
            : throw new FormatException($"Zeile passt nicht zum Format id;name;type;hp;attack: '{line}'");

    public static bool TryParse(string line, [NotNullWhen(true)] out Monster? monster)
    {
        monster = null;
        // TrimEntries trimmt jedes Feld. Leere Felder bleiben erhalten (kein RemoveEmptyEntries),
        // sonst stimmt die Spaltenprüfung nicht.
        var p = line.Split(Separator, StringSplitOptions.TrimEntries);
        // Das Original prüfte die Spaltenzahl nicht; eine kurze Zeile endete in einem Indexfehler.
        if (p.Length != Columns) return false;
        // InvariantCulture + NumberStyles.Integer: unabhängig von der Sprache des Rechners,
        // keine Tausenderpunkte, keine Währungszeichen.
        if (!int.TryParse(p[0], NumberStyles.Integer, CultureInfo.InvariantCulture, out var id)) return false;
        if (!int.TryParse(p[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out var hp)) return false;
        if (!int.TryParse(p[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out var attack)) return false;
        monster = new Monster(id, p[1], p[2], hp, attack);
        return true;
    }
}
