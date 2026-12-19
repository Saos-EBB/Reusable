/*
 * Atomar schreiben: Temp-Datei im Zielordner, dann rename (optional mit .bak davor)
 * Wozu:      Ein Abbruch mitten im Schreiben darf keine halbe Datei hinterlassen. Leser sehen immer die
 *            alte oder die neue Fassung.
 * Ablauf:    1. Inhalt in eine Temp-Datei mit Zufallssuffix im selben Verzeichnis schreiben.
 *            2. Gibt es das Ziel schon: File.Replace(temp, ziel, backup) tauscht in einem Schritt und
 *               legt dabei auf Wunsch gleich das .bak an. Sonst File.Move(temp, ziel).
 *            3. RestoreBackup() kopiert .bak zurück und löscht es.
 * Herkunft:  eigenes Projekt (privat): storage/json-store.ts, lib/config-store.ts; eigenes Projekt (privat): profile/store.ts
 *            (dort TypeScript, hier nach C# übertragen)
 * Braucht:   .NET 6 oder neuer (Top-Level-Statements)
 * Starten:   dotnet new console -o demo && cp atomares-schreiben-temp-rename.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   ja, am 2026-11-25 mit dotnet 8 (Image mcr.microsoft.com/dotnet/sdk:8.0): Aufruf oben gibt "ok"
 */
using System;
using System.IO;
using System.Linq;

var dir = Directory.CreateTempSubdirectory("atomic-").FullName;
try
{
    var file = Path.Combine(dir, "settings.json");
    AtomicFile.Write(file, "{\"v\":1}\n", backup: true);
    AtomicFile.Write(file, "{\"v\":2}\n", backup: true);
    Check(File.ReadAllText(file) == "{\"v\":2}\n");
    Check(File.ReadAllText(file + ".bak") == "{\"v\":1}\n");

    File.WriteAllText(Path.Combine(dir, ".tmp-abc-settings.json"), "{\"v\":"); // Rest eines Abbruchs
    Check(AtomicFile.List(dir, ".json").SequenceEqual(new[] { "settings.json" }));

    Check(AtomicFile.RestoreBackup(file));
    Check(File.ReadAllText(file) == "{\"v\":1}\n");
    Check(!AtomicFile.RestoreBackup(file));
    Console.WriteLine("ok");
}
finally
{
    Directory.Delete(dir, recursive: true);
}

// Debug.Assert ist im Release-Build wirkungslos, daher eine eigene Prüfung.
static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

public static class AtomicFile
{
    public static void Write(string target, string content, bool backup = false)
    {
        var dir = Path.GetDirectoryName(Path.GetFullPath(target))!;
        Directory.CreateDirectory(dir);
        // Im Zielordner, nicht Path.GetTempFileName(): Replace/Move sind nur innerhalb eines
        // Laufwerks atomar. Der führende Punkt lässt Listings die Datei überspringen.
        var tmp = Path.Combine(dir, $".tmp-{Guid.NewGuid():N}-{Path.GetFileName(target)}");
        try
        {
            File.WriteAllText(tmp, content);
            if (File.Exists(target))
            {
                // File.Replace ist die Operation, die Windows dafür vorsieht (ReplaceFile). Das dritte
                // Argument schreibt die alte Fassung als Backup weg; null = kein Backup.
                File.Replace(tmp, target, backup ? target + ".bak" : null);
            }
            else
            {
                File.Move(tmp, target);
            }
        }
        finally
        {
            File.Delete(tmp); // wirft nicht, wenn die Datei schon weg ist
        }
    }

    public static bool RestoreBackup(string target)
    {
        var bak = target + ".bak";
        if (!File.Exists(bak)) return false;
        File.Copy(bak, target, overwrite: true);
        File.Delete(bak); // einstufig: nach dem Zurückholen gibt es nichts mehr zurückzuholen
        return true;
    }

    /// <summary>Datendateien ohne liegengebliebene Temp-Dateien (führender Punkt).</summary>
    public static string[] List(string dir, string suffix) =>
        Directory.GetFiles(dir)
            .Select(p => Path.GetFileName(p)!)
            .Where(n => n.EndsWith(suffix) && !n.StartsWith('.'))
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();
}
