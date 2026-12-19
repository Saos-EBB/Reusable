/*
 * Slugs für Dateinamen und URLs (Umlaute, Kürzung, zwei Varianten) (C#-Fassung)
 *
 * Wozu:      Aus beliebigem Text einen Namen machen, der in Dateinamen und URL-Pfaden gefahrlos ist:
 *            nur a-z, 0-9 und Bindestrich.
 * Ablauf:    1. Gemeinsame Normalisierung: klein schreiben, Umlaute ausschreiben (ä -> ae), übrige
 *               Akzente abwerfen (é -> e), jede Folge anderer Zeichen zu EINEM "-", Ränder säubern.
 *            2. FileSlug: zusätzlich auf 40 Zeichen kürzen und hängende "-" entfernen.
 *            3. SearchSlug: dieselbe Normalisierung OHNE Kürzung (URL-Pfade, Suchbegriffe).
 * Herkunft:  eigenes Projekt (privat): lib/slugify.ts (TypeScript-Original); eigenes Projekt (privat): web/api/_mail.js (ordner)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Globalization;
using System.Text;

public static class Slugs
{
    public const int MaxFileSlug = 40;

    private static string Normalize(string text)
    {
        // ToLowerInvariant: unabhängig von der Systemsprache (türkisches I).
        // Umlaute VOR der Akzent-Entfernung, sonst würde aus "ä" ein "a" statt "ae".
        var lowered = text.ToLowerInvariant()
            .Replace("ä", "ae").Replace("ö", "oe").Replace("ü", "ue").Replace("ß", "ss");

        var slug = new StringBuilder(lowered.Length);
        var pendingDash = false; // Trenner erst schreiben, wenn danach noch ein gültiges Zeichen kommt
        // FormD zerlegt "é" in "e" + Akzentzeichen; die Akzentzeichen (NonSpacingMark) fallen weg.
        foreach (var c in lowered.Normalize(NormalizationForm.FormD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark) continue;
            // Positivliste. NICHT char.IsLetterOrDigit: das lässt auch kyrillische Buchstaben
            // und fremde Ziffern durch.
            if (c is (>= 'a' and <= 'z') or (>= '0' and <= '9'))
            {
                if (pendingDash && slug.Length > 0) slug.Append('-');
                pendingDash = false;
                slug.Append(c);
            }
            else
            {
                pendingDash = true;
            }
        }
        return slug.ToString();
    }

    /// <summary>Für Dateinamen: gekürzt. Kann leer sein ("???"), der Aufrufer braucht dann einen Ersatzwert.</summary>
    public static string FileSlug(string text)
    {
        var slug = Normalize(text);
        // TrimEnd nach dem Schnitt: sonst bleibt bei einem Schnitt an der Wortgrenze ein "-" hängen.
        return slug.Length > MaxFileSlug ? slug.Substring(0, MaxFileSlug).TrimEnd('-') : slug;
    }

    /// <summary>Für URL-Pfade und Suchbegriffe: NICHT kürzen, sonst ändert sich still der Suchbegriff.</summary>
    public static string SearchSlug(string text) => Normalize(text);
}

public static class Program
{
    public static void Main()
    {
        Expect(Slugs.SearchSlug("Tante Bär"), "tante-baer");
        Expect(Slugs.SearchSlug("  Größe & Maß: Übersicht!  "), "groesse-mass-uebersicht");
        Expect(Slugs.SearchSlug("Café Crème"), "cafe-creme");
        Expect(Slugs.SearchSlug("../../etc/passwd"), "etc-passwd");
        Expect(Slugs.SearchSlug("???"), "");

        const string longTitle = "Junior Fullstack JavaScript TypeScript Entwickler";
        Expect(Slugs.SearchSlug(longTitle), "junior-fullstack-javascript-typescript-entwickler");
        Expect(Slugs.FileSlug(longTitle), "junior-fullstack-javascript-typescript-e");
        Expect(Slugs.FileSlug(new string('a', 39) + " bcd"), new string('a', 39));
        Console.WriteLine("ok");
    }

    private static void Expect(string actual, string expected)
    {
        if (actual != expected) throw new Exception($"erwartet {expected}, bekommen {actual}");
    }
}
