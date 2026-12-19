/*
 * Zwei Datenstände zusammenführen: nur ergänzen, Konflikte melden statt entscheiden
 * Wozu:      Ein Bestand (hier: ein Lebenslauf-Profil) bekommt einen zweiten Import, etwa aus einem neueren
 *            Dokument. Der Import darf nur hinzufügen oder anreichern. Wo beide Seiten etwas Verschiedenes
 *            behaupten, entscheidet nicht der Code: der bestehende Wert bleibt, der Widerspruch geht als
 *            Konflikt an die Oberfläche. Falsch geraten stünde sonst eine falsche Angabe im Profil.
 * Ablauf:    1. Für jeden neuen Eintrag den passenden bestehenden suchen (normalisierter Name, bei Zeiträumen
 *               zusätzlich Überlappung).
 *            2. Kein Treffer: anhängen (bei ID-Kollision neue ID vergeben).
 *            3. Treffer: Feld für Feld zusammenführen. Leer + Wert = Wert. Gleich = bleibt. Verschieden = Konflikt
 *               melden, bestehender Wert bleibt. Listen werden vereinigt.
 *            4. Ergebnis: neuer Bestand, Konfliktliste, Zähler. Der alte Bestand wird nicht verändert.
 * Herkunft:  eigenes Projekt (privat): profile/merge.ts, test/merge.test.ts
 * Braucht:   .NET 8 oder neuer (Records, Top-Level-Programm), sonst nichts
 * Starten:   in einem leeren Ordner `dotnet new console`, Datei als Program.cs ablegen, `dotnet run`
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

// ---- Demo ----
Check(Merge.PeriodsOverlap("2020", "2021", "2021-12", null));      // "2021" endet im Dezember
Check(!Merge.PeriodsOverlap("2020", "2021-06", "2021-07", null));

var baseProfile = new Profile(
    new[] { new Experience("e1", "Acme GmbH", "2020", null, "Developer", new[] { "TypeScript" }, null) },
    new[] { new Skill("s1", "JS", Level.Basic) });

var result = Merge.MergeProfile(baseProfile, new Profile(
    new[]
    {
        // dieselbe Station, anders geschrieben: füllt To, widerspricht bei Position, bringt eine Technologie mit
        new Experience("x1", "ACME-GmbH", "2021-03", "2022-06", "Senior Developer", new[] { "typescript", "Docker" }, "2026-01-01"),
        // gleiche Firma, aber Jahre früher: eigene Station. Ihre ID kollidiert mit der bestehenden.
        new Experience("e1", "Acme GmbH", "2015", "2016", "Intern", Array.Empty<string>(), null),
    },
    new[] { new Skill("x2", "JavaScript", Level.Expert), new Skill("x3", "Rust", null) }));

Check(baseProfile.Experience[0].To is null && baseProfile.Skills[0].Level == Level.Basic); // alter Bestand unverändert
Check(result.AddedExperience == 1 && result.AddedSkills == 1 && result.MergedExperience == 1 && result.MergedSkills == 1);

var station = result.Profile.Experience[0];
Check(station.To == "2022-06");            // Lücke gefüllt
Check(station.Position == "Developer");    // bestehender Wert bleibt ...
Check(result.Conflicts.Count == 1          // ... und der Widerspruch wird gemeldet
      && result.Conflicts[0] == new Conflict("e1", "Acme GmbH, Developer", "position", "Developer", "Senior Developer"));
Check(station.Technologies.SequenceEqual(new[] { "TypeScript", "Docker" }));
Check(station.ConfirmedAt == "2026-01-01");

var intern = result.Profile.Experience[1];
Check(intern.Position == "Intern" && intern.Id != "e1"); // kollidierende ID wurde ersetzt
Check(result.Profile.Skills[0].Level == Level.Expert && result.Profile.Skills[1].Name == "Rust");
Console.WriteLine("ok");

// Debug.Assert verschwindet im Release-Build, deshalb eine eigene Prüfung.
static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

// ---- Datentypen ----
// Records: unveränderlich, Wertvergleich, `with` erzeugt eine geänderte Kopie. Genau das braucht ein Merge,
// der den alten Bestand nicht anfassen darf.
public sealed record Conflict(string Id, string Label, string Field, string Existing, string Incoming);

public interface IHasId { string Id { get; } }

/// <summary>To = null heißt "läuft noch". ConfirmedAt = vom Menschen bestätigt.</summary>
public sealed record Experience(string Id, string Company, string From, string? To, string Position,
    IReadOnlyList<string> Technologies, string? ConfirmedAt) : IHasId;

// Reihenfolge der Enum-Werte ist die Rangfolge; null (kein Niveau genannt) liegt darunter.
public enum Level { Basic, Good, Expert }

public sealed record Skill(string Id, string Name, Level? Level) : IHasId;

public sealed record Profile(IReadOnlyList<Experience> Experience, IReadOnlyList<Skill> Skills);

public sealed record MergeResult(Profile Profile, IReadOnlyList<Conflict> Conflicts,
    int AddedExperience, int AddedSkills, int MergedExperience, int MergedSkills);

public static class Merge
{
    // ---- Bausteine ----
    /// <summary>"ACME GmbH" und "Acme-GmbH " sind derselbe Name: klein, ohne Diakritika, nur a-z und 0-9.</summary>
    public static string NormalizeName(string value)
    {
        var sb = new StringBuilder();
        // FormKD zerlegt "é" in "e" + Akzentzeichen; das Akzentzeichen fällt unten durch den a-z-Filter.
        // ToLowerInvariant, nicht ToLower: mit türkischer Kultur würde "I" sonst zu "ı".
        foreach (var c in value.ToLowerInvariant().Normalize(NormalizationForm.FormKD))
            if (c is >= 'a' and <= 'z' or >= '0' and <= '9') sb.Append(c);
        return sb.ToString();
    }

    // Kurzformen, die Leute wirklich schreiben. Absichtlich klein gehalten: eine lange Liste fängt an, Dinge
    // zusammenzulegen, die sich nur ähnlich sehen.
    private static readonly Dictionary<string, string> SkillAliases = new()
    {
        ["js"] = "javascript", ["ts"] = "typescript", ["postgres"] = "postgresql", ["k8s"] = "kubernetes",
    };

    public static string NormalizeSkill(string name)
    {
        var key = NormalizeName(name);
        return SkillAliases.TryGetValue(key, out var alias) ? alias : key;
    }

    /// <summary>Monate seit dem Jahr 0. Damit lassen sich "2021" und "2021-03" vergleichen: ein bloßes Jahr
    /// steht als Anfang für Januar und als Ende für Dezember.</summary>
    private static int ToMonth(string point, bool asEnd)
    {
        var parts = point.Split('-');
        var year = int.Parse(parts[0], CultureInfo.InvariantCulture);
        if (parts.Length == 1) return year * 12 + (asEnd ? 11 : 0);
        return year * 12 + int.Parse(parts[1], CultureInfo.InvariantCulture) - 1;
    }

    public static bool PeriodsOverlap(string fromA, string? toA, string fromB, string? toB)
    {
        int End(string? to) => to is null ? int.MaxValue : ToMonth(to, true); // offen = läuft noch
        return ToMonth(fromA, false) <= End(toB) && ToMonth(fromB, false) <= End(toA);
    }

    /// <summary>Vereinigt zwei Listen; die Schreibweise des ersten Vorkommens bleibt.</summary>
    private static List<string> Union(IEnumerable<string> a, IEnumerable<string> b)
    {
        var seen = new HashSet<string>();
        var result = new List<string>();
        foreach (var value in a.Concat(b))
        {
            var key = NormalizeName(value);
            if (key != "" && seen.Add(key)) result.Add(value);
        }
        return result;
    }

    private sealed record Sink(List<Conflict> Conflicts, string Id, string Label);

    /// <summary>Das Herz des Musters. Übernimmt den neuen Wert nur, wo vorher nichts stand. Zwei verschiedene
    /// gefüllte Werte sind ein Konflikt; der bestehende bleibt, bis ein Mensch entscheidet.
    /// Achtung: null zählt als "leer". Ein Feld, in dem null eine eigene Aussage ist (To = null heißt
    /// "läuft noch"), wird deshalb von einem Enddatum aus dem Import gefüllt. Das ist hier gewollt.</summary>
    private static string? MergeField(Sink sink, string field, string? existing, string? incoming)
    {
        if (string.IsNullOrEmpty(existing)) return string.IsNullOrEmpty(incoming) ? existing : incoming;
        if (string.IsNullOrEmpty(incoming) || existing == incoming) return existing;
        sink.Conflicts.Add(new Conflict(sink.Id, sink.Label, field, existing, incoming));
        return existing;
    }

    /// <summary>Allgemeiner Listen-Merge. Was "derselbe Eintrag" heißt und wie zwei Einträge verschmelzen,
    /// kommt als Funktion herein; der Ablauf (suchen, anhängen oder verschmelzen, zählen) ist für alle
    /// Arten gleich. withId erzeugt die Kopie mit neuer ID (bei Records: e => e with { Id = id }).</summary>
    private static (List<T> List, int Added, int Merged) MergeList<T>(
        IReadOnlyList<T> existing, IReadOnlyList<T> incoming,
        Func<T, T, bool> matches, Func<T, string> label,
        Func<T, T, Sink, T> merge, Func<T, string, T> withId,
        List<Conflict> conflicts) where T : IHasId
    {
        var list = existing.ToList(); // Kopie: der übergebene Bestand bleibt unverändert
        var usedIds = list.Select(e => e.Id).ToHashSet();
        int added = 0, merged = 0;
        foreach (var candidate in incoming)
        {
            var index = list.FindIndex(e => matches(e, candidate));
            if (index == -1)
            {
                // Zwei Einträge mit derselben ID: beim nächsten Zugriff über die ID wäre einer still verschwunden.
                var id = usedIds.Contains(candidate.Id) ? Guid.NewGuid().ToString() : candidate.Id;
                usedIds.Add(id);
                list.Add(withId(candidate, id));
                added++;
            }
            else
            {
                var current = list[index];
                list[index] = merge(current, candidate, new Sink(conflicts, current.Id, label(current)));
                merged++;
            }
        }
        return (list, added, merged);
    }

    // ---- Anwendung auf zwei Arten von Einträgen ----
    public static MergeResult MergeProfile(Profile baseProfile, Profile incoming)
    {
        var conflicts = new List<Conflict>();
        var experience = MergeList(
            baseProfile.Experience, incoming.Experience,
            // Name allein reicht nicht: wer zweimal bei derselben Firma war, hat zwei Einträge. Erst Name UND
            // überlappender Zeitraum heißt "dieselbe Station".
            (a, b) => NormalizeName(a.Company) == NormalizeName(b.Company) && PeriodsOverlap(a.From, a.To, b.From, b.To),
            e => $"{e.Company}, {e.Position}",
            (old, neu, sink) => old with
            {
                Position = MergeField(sink, "position", old.Position, neu.Position)!,
                To = MergeField(sink, "to", old.To, neu.To),
                Technologies = Union(old.Technologies, neu.Technologies),
                // Bestätigt schlägt unbestätigt; sonst bleibt, was da war.
                ConfirmedAt = old.ConfirmedAt ?? neu.ConfirmedAt,
            },
            (e, id) => e with { Id = id },
            conflicts);
        var skills = MergeList(
            baseProfile.Skills, incoming.Skills,
            (a, b) => NormalizeSkill(a.Name) == NormalizeSkill(b.Name),
            s => s.Name,
            // Beim Niveau gewinnt das höhere OHNE Konflikt: zwei Belege für dieselbe Fähigkeit widersprechen
            // sich nicht. Nicht jedes Feld braucht dieselbe Regel; welche gilt, ist eine fachliche
            // Entscheidung je Feld. (null wird als -1 gewertet, also unter Basic.)
            (old, neu, _) => old with { Level = Rank(neu.Level) > Rank(old.Level) ? neu.Level : old.Level },
            (s, id) => s with { Id = id },
            conflicts);
        return new MergeResult(new Profile(experience.List, skills.List), conflicts,
            experience.Added, skills.Added, experience.Merged, skills.Merged);
    }

    private static int Rank(Level? level) => level is null ? -1 : (int)level.Value;
}
