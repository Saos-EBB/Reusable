/*
 * Rasterspiel mit Feldcodes und Aufdecken im Umkreis
 *
 * Wozu:      Gerüst für Rasterspiele im Terminal (Minesweeper, Schiffe versenken, Brettspiele): ein 2D-Feld aus
 *            Zustandscodes, Eingaben wie "B7" prüfen und in Indizes umrechnen, einen Umkreis um ein Feld bearbeiten,
 *            ohne über den Rand zu greifen, und das Spielende über Zähler bestimmen.
 * Ablauf:    1. Feld füllen: jeder Wert ist ein Code (Mine, sicher mit Radius 0/1/2, aufgedeckt, aufgedeckte Mine).
 *            2. Eingabe lesen, auf Form und Grenzen prüfen, in (Zeile, Spalte) umrechnen.
 *            3. Der Code des gewählten Feldes bestimmt den Radius: 1×1, 3×3 oder 5×5 wird aufgedeckt. Mine = verloren.
 *            4. Im Umkreis jedes Feld innerhalb der Grenzen umsetzen und dabei zwei Zähler führen.
 *            5. Gewonnen, wenn alle sicheren Felder aufgedeckt oder alle Minen im Umkreis sichtbar geworden sind.
 *            Bewusst anders als echtes Minesweeper: keine Nachbarzahlen, kein rekursives Aufdecken.
 * Herkunft:  eigenes Projekt (privat): MineSweaper/MinesweaperV2.java (Java; hier nach C# übertragen).
 *            Berichtigt gegenüber dem Original: Spaltengrenze gegen die Spaltenzahl statt gegen die Zeilenzahl;
 *            eine schon aufgedeckte Mine zählt als "schon aufgedeckt".
 * Braucht:   .NET 8, C# 12.
 * Starten:   dotnet new console -o minefield && diese Datei als Program.cs hineinkopieren && dotnet run --project minefield
 *            dotnet run --project minefield -- play    (spielen im Terminal)
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

// ---------------------------------------------------------------- Demo (Top-Level-Anweisungen müssen vor den Typen stehen)
if (args.Length > 0 && args[0] == "play") { Play(); return; }

// 4 Zeilen × 6 Spalten, absichtlich nicht quadratisch. Minen (0) auf B1 und D0.
var f = Minefield.Parse("113111", "101111", "111112", "011111");
Outcome Pick(string text) => f.Pick(f.ParsePosition(text) ?? throw new Exception("ungültig: " + text));

Require(f.SafeTotal == 22 && f.HiddenMines == 2, "Zähler nach dem Aufbau");
Require(f.ParsePosition(" b3 ") == new Position(1, 3), "Kleinbuchstaben und Leerraum");
foreach (string bad in new[] { "E0", "A6", "A", "A10", "7B", "" })
    Require(f.ParsePosition(bad) is null, "ungültig: " + bad);

Require(Pick("A0") == Outcome.Continue && f.Revealed == 1, "Radius 0 deckt ein Feld auf");
Require(Pick("A0") == Outcome.AlreadyRevealed, "zweimal dasselbe Feld");

// C5 hat Radius 1 und liegt am rechten Rand: Zeilen B-D, Spalten 4-5 = 6 Felder.
// Mit der Spaltengrenze gegen die Zeilenzahl (4) wären die Spalten 4 und 5 nie aufgedeckt worden.
Require(Pick("C5") == Outcome.Continue && f.Revealed == 7, "Umkreis am rechten Rand");

// A2 hat Radius 2 am oberen Rand: Zeilen A-C, Spalten 0-4 = 15 Felder, davon 1 Mine und 3 schon aufgedeckt.
Require(Pick("A2") == Outcome.Continue, "Umkreis am oberen Rand");
Require(f.Revealed == 18 && f.HiddenMines == 1, "nichts doppelt gezählt");
Require(Pick("B1") == Outcome.AlreadyRevealed, "sichtbare Mine ist kein neuer Zug");
Require(Pick("D0") == Outcome.Exploded, "verborgene Mine");

Require(Minefield.Parse("31", "11").Pick(new Position(0, 0)) == Outcome.Won, "alle sicheren Felder aufgedeckt");
Require(Minefield.Parse("2011", "1111").Pick(new Position(0, 0)) == Outcome.Won, "alle Minen sichtbar");

Console.Write(f.Render());
Console.WriteLine("demo ok: Eingabeprüfung, Umkreis an den Rändern, Zähler und Spielende geprüft");

static void Require(bool ok, string what) { if (!ok) throw new Exception("fehlgeschlagen: " + what); }

// ---------------------------------------------------------------- Spiel im Terminal
static void Play()
{
    var field = Minefield.Random(10, 10, new Random());
    var tried = new HashSet<string>();                    // HashSet statt Liste: Add() meldet, ob der Wert neu war
    while (true)
    {
        Console.Write(field.Render() + "Feld (z. B. B7)? ");
        string? line = Console.ReadLine();
        if (line is null) return;                         // Eingabe zu Ende (Strg+D / Strg+Z): ReadLine liefert null
        string input = line.Trim().ToUpperInvariant();
        if (field.ParsePosition(input) is not Position position || !tried.Add(input))
        {
            Console.WriteLine("Ungültig oder schon versucht.");
            continue;
        }
        switch (field.Pick(position))
        {
            case Outcome.Exploded: Console.WriteLine("Mine. Verloren."); return;
            case Outcome.Won: Console.WriteLine(field.Render() + "Gewonnen!"); return;
            case Outcome.AlreadyRevealed: Console.WriteLine("Schon aufgedeckt."); break;
            case Outcome.Continue: Console.WriteLine($"{field.Revealed}/{field.SafeTotal} aufgedeckt, noch {field.HiddenMines} Minen verborgen."); break;
        }
    }
}

// ---------------------------------------------------------------- Muster
// Feldzustände mit Namen statt nackter Zahlen.
public enum Cell { Mine, SafeSmall, SafeMedium, SafeLarge, Revealed, RevealedMine }
public enum Outcome { Continue, AlreadyRevealed, Exploded, Won }

// record struct: Wertvergleich (==) ohne eigenen Code, keine Speicheranforderung je Position.
public readonly record struct Position(int Row, int Col);

public sealed class Minefield
{
    // Cell[,] (rechteckig) statt Cell[][]: alle Zeilen garantiert gleich lang, Größe über GetLength.
    private readonly Cell[,] cells;
    private readonly int rows, cols;

    public int HiddenMines { get; private set; }          // Minen, die noch nicht sichtbar sind
    public int SafeTotal { get; }                         // sichere Felder insgesamt
    public int Revealed { get; private set; }             // davon aufgedeckt

    public Minefield(Cell[,] cells)
    {
        this.cells = cells;
        rows = cells.GetLength(0);
        cols = cells.GetLength(1);
        HiddenMines = cells.Cast<Cell>().Count(c => c == Cell.Mine);
        SafeTotal = rows * cols - HiddenMines;
    }

    /// <summary>Festes Feld aus Ziffern '0'..'3' je Zelle (0 = Mine), für Tests.</summary>
    public static Minefield Parse(params string[] lines)
    {
        var cells = new Cell[lines.Length, lines[0].Length];
        for (int r = 0; r < lines.Length; r++)
            for (int c = 0; c < lines[r].Length; c++) cells[r, c] = (Cell)(lines[r][c] - '0');
        return new Minefield(cells);
    }

    public static Minefield Random(int rows, int cols, Random random)
    {
        var cells = new Cell[rows, cols];
        for (int r = 0; r < rows; r++)
            for (int c = 0; c < cols; c++) cells[r, c] = (Cell)random.Next(4);   // 0..3: ein Viertel Minen
        return new Minefield(cells);
    }

    /// <summary>"B7" -> Zeile 1, Spalte 7. null bei falscher Form oder außerhalb des Feldes.</summary>
    public Position? ParsePosition(string input)
    {
        string s = input.Trim().ToUpperInvariant();       // Invariant: in türkischer Kultur wird "i" sonst zu "İ"
        if (s.Length != 2) return null;                   // eine Ziffer: reicht für bis zu 10 Spalten
        int row = s[0] - 'A', col = s[1] - '0';           // char rechnet wie eine Zahl
        return row >= 0 && row < rows && col >= 0 && col < cols ? new Position(row, col) : null;
    }

    public Outcome Pick(Position p)
    {
        // switch-Ausdruck: der Radius je Code an einer Stelle; -1 steht für "schon aufgedeckt".
        int radius = cells[p.Row, p.Col] switch
        {
            Cell.SafeSmall => 0,
            Cell.SafeMedium => 1,
            Cell.SafeLarge => 2,
            Cell.Mine => int.MinValue,
            _ => -1,
        };
        if (radius == int.MinValue) return Outcome.Exploded;
        if (radius < 0) return Outcome.AlreadyRevealed;

        // Umkreis: jede Schleife prüft ihre EIGENE Grenze (Zeilen gegen rows, Spalten gegen cols).
        for (int r = p.Row - radius; r <= p.Row + radius; r++)
        {
            if (r < 0 || r >= rows) continue;
            for (int c = p.Col - radius; c <= p.Col + radius; c++)
            {
                if (c < 0 || c >= cols) continue;
                switch (cells[r, c])
                {
                    case Cell.Mine: cells[r, c] = Cell.RevealedMine; HiddenMines--; break;
                    case Cell.SafeSmall or Cell.SafeMedium or Cell.SafeLarge: cells[r, c] = Cell.Revealed; Revealed++; break;
                    // schon aufgedeckt: nicht doppelt zählen
                }
            }
        }
        return Revealed == SafeTotal || HiddenMines == 0 ? Outcome.Won : Outcome.Continue;
    }

    public string Render()
    {
        var sb = new StringBuilder("  ");
        for (int c = 0; c < cols; c++) sb.Append(' ').Append(c).Append(' ');
        sb.Append('\n');
        for (int r = 0; r < rows; r++)
        {
            sb.Append((char)('A' + r)).Append(' ');
            for (int c = 0; c < cols; c++)
                sb.Append(cells[r, c] switch { Cell.Revealed => "[ ]", Cell.RevealedMine => "[*]", _ => "[?]" });
            sb.Append('\n');
        }
        return sb.ToString();
    }
}
