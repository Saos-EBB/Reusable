/*
 * Duplikate nach neu berechnetem Schlüssel gruppieren, Merge erst planen, dann ausführen
 * Wozu:      Im Bestand liegen Datensätze doppelt, weil sich die Regel für die ID geändert hat oder weil
 *            dieselbe Sache zweimal eingesammelt wurde. Dieses Muster findet die Gruppen, entscheidet
 *            nachvollziehbar, welcher Datensatz bleibt, und räumt erst dann auf. Finden und Planen ändern nichts.
 * Ablauf:    1. FindDuplicates: Schlüssel für jeden Datensatz NEU berechnen (nicht die gespeicherte ID nehmen),
 *               danach gruppieren. Datensätze mit zu wenig Angaben überspringen.
 *            2. PlanMerge (reine Funktion): der neueste bleibt, übernimmt aber das älteste Erstdatum; alle anderen gehen.
 *            3. MergeGroups: Plan ausführen. Abhängige Dateien (hier: ein Anhang je Datensatz) über übergebene
 *               Operationen retten, dann den zusammengeführten Datensatz unter dem alten Datum SPEICHERN, erst danach
 *               die alten Stände löschen. Schlägt das Speichern fehl, ist noch nichts gelöscht.
 * Herkunft:  eigenes Projekt (privat): lib/duplicates.ts, test/duplicates.test.ts (TypeScript, hier nach C# übertragen)
 * Braucht:   .NET 8 (records, Top-Level-Statements, nullable aktiviert)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   ja, am 2026-11-25 mit dotnet 8 (dotnet new console, Program.cs ersetzt, dotnet run)
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

Item Make(string id, string title, string company, int day)
{
    var stamp = new DateTimeOffset(2026, 7, day, 8, 0, 0, TimeSpan.Zero);
    return new Item(id, title, company, stamp, stamp);
}

Item a = Make("old-rule-1", "Junior Developer (m/w/d)", "Test GmbH", 1);   // ID nach alter Regel
Item b = Make("new-rule-9", "JUNIOR DEVELOPER – m/w/d", "Test GmbH", 5);   // gleiche Stelle, andere ID
Item c = Make("new-rule-9", "Junior Developer (m/w/d)", "Test GmbH", 3);   // erneut eingesammelt: gleiche ID wie b
Item other = Make("x", "Senior Developer", "Test GmbH", 2);
Item noCompany1 = Make("y", "Developer", "", 1);
Item noCompany2 = Make("z", "Developer", " ", 2);

List<DuplicateGroup> groups = Duplicates.FindDuplicates(new[] { b, other, a, noCompany1, c, noCompany2 });
Check(groups.Count == 1, "die beiden ohne Firma bilden keine Gruppe");
Check(groups[0].Items.SequenceEqual(new[] { a, c, b }), "aufsteigend nach FirstSeen");

MergePlan plan = Duplicates.PlanMerge(groups[0]);
Check(ReferenceEquals(plan.Keep, b) && plan.FirstSeen == a.FirstSeen, "neuester bleibt, ältestes Datum");
Check(plan.Remove.SequenceEqual(new[] { a, c }), "c hat dieselbe Id wie b und wird trotzdem entfernt");

var storage = new MemoryStorage();
foreach (Item it in new[] { a, b, c, other }) storage.Save(it);
// ReferenceEqualityComparer, weil records nach Inhalt verglichen werden und die Attrappe genau EIN Objekt meint.
var notes = new Dictionary<Item, string>(ReferenceEqualityComparer.Instance) { [a] = "note-a.md", [c] = "note-c.md" };
var carried = new List<string>();
var fixedNow = new DateTimeOffset(2026, 8, 1, 0, 0, 0, TimeSpan.Zero);

int merged = Duplicates.MergeGroups(
    groups, storage,
    findAttachment: it => notes.GetValueOrDefault(it),
    carryAttachment: (from, to) => carried.Add($"{from} -> {to.Id}"),
    now: () => fixedNow);
Check(merged == 1, "eine Gruppe");
Check(carried.SequenceEqual(new[] { "note-c.md -> new-rule-9" }), "Anhang vom jüngsten Zwilling");
Check(storage.Files.Keys.SequenceEqual(new[] { "2026-07-01_new-rule-9.json", "2026-07-02_x.json" }), "keine Leiche vom 05.");
Item kept = storage.Files["2026-07-01_new-rule-9.json"];
Check(kept.Title == b.Title && kept.FirstSeen == a.FirstSeen, "Inhalt neu, Erstdatum alt");
Check(kept.UpdatedAt == fixedNow, "UpdatedAt aus der injizierten Uhr");

// Fehlerfall: Save wirft (Platte voll). Nichts darf gelöscht sein, alle Datensätze bleiben da.
var broken = new FailingStorage();
foreach (Item it in new[] { a, b, c, other }) broken.Files[broken.NameOf(it)] = it;
var before = broken.Files.Keys.ToList();
try
{
    Duplicates.MergeGroups(groups, broken, _ => null, (_, _) => { }, () => fixedNow);
    throw new Exception("Save hätte werfen müssen");
}
catch (InvalidOperationException) { /* erwartet */ }
Check(broken.Files.Keys.SequenceEqual(before), "nach Fehler bleiben alle Dateien");

// Gleicher Dateiname: der behaltene Stand hat schon das älteste Datum. Nichts darf versehentlich gelöscht werden.
Item d = Make("same", "Dev", "Co", 1);
Item e = Make("same", "DEV", "Co", 1);
var same = new MemoryStorage();
same.Save(d);
Duplicates.MergeGroups(Duplicates.FindDuplicates(new[] { d, e }), same, _ => null, (_, _) => { }, () => fixedNow);
Check(same.Files.Keys.SequenceEqual(new[] { "2026-07-01_same.json" }), "gleicher Name bleibt");
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

/// Id = gespeicherte ID; kann aus einer älteren Fassung der Schlüsselregel stammen.
public sealed record Item(string Id, string Title, string Company, DateTimeOffset FirstSeen, DateTimeOffset UpdatedAt);

public sealed record DuplicateGroup(string Key, IReadOnlyList<Item> Items);   // Items aufsteigend nach FirstSeen

public sealed record MergePlan(Item Keep, DateTimeOffset FirstSeen, IReadOnlyList<Item> Remove);

public interface IStorage
{
    void Save(Item item);
    /// Löscht genau diesen gespeicherten Stand (die Datei, deren Name aus FirstSeen + Id entsteht).
    void Delete(Item item);
}

public static class Duplicates
{
    private static readonly Regex NotLetterOrDigit = new(@"[^\p{L}\p{N}]+");

    private static string Norm(string s) => NotLetterOrDigit.Replace(s.ToLowerInvariant(), " ").Trim();

    /// Aktuelle Schlüsselregel (hier bewusst simpel; ausführlich im Eintrag stabile-id-per-hash).
    /// '\u001f' als Feldgrenze kann in Norm() nicht vorkommen.
    public static string KeyOf(Item item) => Norm(item.Title) + '\u001f' + Norm(item.Company);

    /// Reine Leseoperation. Gruppiert nach KeyOf(item) statt item.Id: Datensätze, die VOR einer Änderung der
    /// Schlüsselregel gespeichert wurden, tragen noch die alte ID und würden über die ID nie zusammenfinden.
    public static List<DuplicateGroup> FindDuplicates(IEnumerable<Item> items) =>
        items
            // Fehlt ein Schlüsselfeld, trägt der Schlüssel zu wenig: zwei verschiedene "Entwickler" ohne Firma
            // würden verschmolzen. Ein Merge löscht Daten, ein übersehenes Duplikat nicht. Im Zweifel nicht mergen.
            .Where(item => !string.IsNullOrWhiteSpace(item.Company) && !string.IsNullOrWhiteSpace(item.Title))
            .GroupBy(KeyOf)
            .Where(group => group.Count() > 1)
            .Select(group => new DuplicateGroup(group.Key, group.OrderBy(item => item.FirstSeen).ToList()))
            .ToList();

    /// Rein funktional: entscheidet nur. So lässt sich der Plan anzeigen ("Probelauf") und ohne Dateisystem testen.
    /// Der neueste Datensatz bleibt (frischester Inhalt), das Erstdatum kommt vom ältesten.
    public static MergePlan PlanMerge(DuplicateGroup group)
    {
        Item oldest = group.Items[0];
        Item newest = group.Items[^1];
        // ReferenceEquals mit Absicht, weder == noch Vergleich der Id: wurde dieselbe Sache zweimal eingesammelt,
        // tragen beide Datensätze dieselbe Id, und zwei records mit gleichem Inhalt sind ==. In beiden Fällen
        // bliebe ein Duplikat stehen.
        return new MergePlan(newest, oldest.FirstSeen, group.Items.Where(item => !ReferenceEquals(item, newest)).ToList());
    }

    /// findAttachment/carryAttachment: der Anhang liegt nicht im Datensatz, sondern als eigene Datei. Wie man ihn
    /// findet und umhängt, weiß der Aufrufer. Damit läuft der Ablauf im Test gegen Attrappen.
    public static int MergeGroups(
        IReadOnlyList<DuplicateGroup> groups,
        IStorage storage,
        Func<Item, string?> findAttachment,
        Action<string, Item> carryAttachment,
        Func<DateTimeOffset>? now = null)   // Uhr injiziert, für Tests mit festem Datum
    {
        now ??= () => DateTimeOffset.UtcNow;
        foreach (DuplicateGroup group in groups)
        {
            MergePlan plan = PlanMerge(group);
            // Hat der behaltene Datensatz keinen Anhang, den des JÜNGSTEN entfernten übernehmen (Remove ist
            // aufsteigend sortiert, darum rückwärts). Das muss VOR dem Löschen passieren.
            if (findAttachment(plan.Keep) is null)
            {
                foreach (Item twin in plan.Remove.Reverse())
                {
                    if (findAttachment(twin) is not string found) continue;
                    carryAttachment(found, plan.Keep);
                    break;
                }
            }
            // ERST speichern, DANN löschen: wirft Save (Platte voll, Absturz), sind alle alten Stände noch da.
            // In der umgekehrten Reihenfolge wäre bei einem Fehler der ganze Gruppenbestand weg.
            Item mergedItem = plan.Keep with { FirstSeen = plan.FirstSeen, UpdatedAt = now() };
            storage.Save(mergedItem);
            // Alte Stände exakt löschen, NICHT "update": der Dateiname hängt vom Datum ab, ein geändertes FirstSeen
            // schriebe eine neue Datei und ließe die alte liegen. Ausnahme: gleiche Id UND gleiches FirstSeen wie der
            // neue Stand = dieselbe Datei, die Save schon überschrieben hat; Löschen würde den neuen Datensatz entfernen.
            foreach (Item old in plan.Remove.Append(plan.Keep))
            {
                if (old.Id == mergedItem.Id && old.FirstSeen == mergedItem.FirstSeen) continue;
                storage.Delete(old);
            }
        }
        return groups.Count;
    }
}

/// Attrappe: "Dateien" in einem sortierten Dictionary, Dateiname aus Datum + Id wie im echten Speicher.
public class MemoryStorage : IStorage
{
    public SortedDictionary<string, Item> Files { get; } = new(StringComparer.Ordinal);

    private static string FileName(Item item) => $"{item.FirstSeen:yyyy-MM-dd}_{item.Id}.json";
    public string NameOf(Item item) => FileName(item);

    public virtual void Save(Item item) => Files[FileName(item)] = item;

    public void Delete(Item item) => Files.Remove(FileName(item));
}

/// Attrappe, deren Save immer scheitert (Platte voll): zeigt, dass vorher nichts gelöscht wird.
public sealed class FailingStorage : MemoryStorage
{
    public override void Save(Item item) => throw new InvalidOperationException("Platte voll");
}
