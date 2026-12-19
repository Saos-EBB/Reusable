/*
 * Konfig-Einträge gegen ein Feldschema prüfen, fehlerhafte überspringen statt abbrechen
 *
 * Wozu:      Eine Konfigdatei enthält eine Liste gleichartiger Einträge (hier: Suchanfragen pro Portal), die
 *            ein Mensch pflegt. Ein Tippfehler in einem von zwanzig Einträgen soll weder still verschluckt
 *            werden noch den ganzen Lauf kosten. Jeder Adapter beschreibt seine Felder als Daten.
 * Ablauf:    1. Schema pro Adapter: Liste von QueryField (Key, Required).
 *            2. CheckQuery(schema, query) liefert Probleme als Daten: Missing oder Unknown (Records).
 *            3. Describe macht daraus Text (switch-Ausdruck mit Mustern).
 *            4. UsableQueries filtert beim Lauf: fehlerhafte Einträge fallen mit Warnung heraus.
 *            5. Beim Speichern dieselbe Prüfung streng anwenden: irgendein Problem → nichts schreiben.
 * Herkunft:  eigenes Projekt (privat): lib/query-schema.ts, lib/config-store.ts (validateSources); hier nach C# übertragen
 * Braucht:   .NET 8 (C# 12), keine Pakete
 * Starten:   In ein Konsolenprojekt legen (dotnet new console), als Program.cs, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

var jobs = new Adapter("jobs", [new QueryField("keyword", Required: true), new QueryField("location")]);

Check(QuerySchema.CheckQuery(jobs.QuerySchema, Q(("keyword", "python"), ("location", "Wien"))).Count == 0);

var problems = QuerySchema.CheckQuery(jobs.QuerySchema, Q(("keyword", "   "), ("locaton", "Wien")));
Check(problems.Count == 2);
Check(problems[0] is Missing { Key: "keyword" });
Check(problems[1] is Unknown { Key: "locaton" } u && u.Expected.SequenceEqual(["keyword", "location"]));

var warnings = new List<string>();
var queries = new List<Dictionary<string, string>>
{
    Q(("keyword", "python")), Q(("location", "Graz")), Q(("keyword", "java"), ("location", "Linz")),
};
var usable = QuerySchema.UsableQueries(jobs, queries, warnings.Add);
Check(usable.Count == 2 && usable[0] == queries[0] && usable[1] == queries[2]); // zwei von drei laufen
Check(warnings.SequenceEqual(["[jobs] Anfrage 2 übersprungen: Pflichtfeld \"keyword\" fehlt"]));

Check(QuerySchema.ValidateForSave(jobs, [queries[0]]).Count == 0);
Check(QuerySchema.ValidateForSave(jobs, [Q(("keyword", "x"), ("page", "2"))])
    .SequenceEqual(["Anfrage 1: unbekannter Schlüssel \"page\", erwartet: keyword, location"]));

Console.WriteLine("ok: Probleme als Daten, Lauf überspringt, Speichern lehnt ab");

// Debug.Assert wird im Release-Build entfernt; die Demo soll immer prüfen.
static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Demo-Prüfung fehlgeschlagen");
}

static Dictionary<string, string> Q(params (string Key, string Value)[] pairs) =>
    pairs.ToDictionary(p => p.Key, p => p.Value);

public record QueryField(string Key, bool Required = false);

public record Adapter(string Name, IReadOnlyList<QueryField> QuerySchema);

// Probleme als Datentypen statt als fertige Sätze: Tests vergleichen Werte, und eine Oberfläche kann auf
// die Art reagieren. Der private Konstruktor verhindert weitere Unterarten außerhalb dieser Datei.
public abstract record QueryProblem
{
    private protected QueryProblem() { }
}

public sealed record Missing(string Key) : QueryProblem;

// Achtung: Records vergleichen Listen-Felder nach Referenz, nicht nach Inhalt. Deshalb oben SequenceEqual.
public sealed record Unknown(string Key, IReadOnlyList<string> Expected) : QueryProblem;

public static class QuerySchema
{
    /// <summary>Leere Liste = in Ordnung.</summary>
    public static List<QueryProblem> CheckQuery(IReadOnlyList<QueryField> schema, IReadOnlyDictionary<string, string> query)
    {
        var known = schema.Select(f => f.Key).ToList();
        var problems = new List<QueryProblem>();
        foreach (var field in schema)
        {
            // IsNullOrWhiteSpace: nur Leerzeichen zählt als fehlend, sonst geht eine leere Suche hinaus.
            if (field.Required && string.IsNullOrWhiteSpace(query.GetValueOrDefault(field.Key)))
                problems.Add(new Missing(field.Key));
        }
        // Unbekannte Schlüssel sind fast immer Tippfehler ("locaton").
        problems.AddRange(query.Keys.Where(k => !known.Contains(k)).Select(k => new Unknown(k, known)));
        return problems;
    }

    public static string Describe(QueryProblem p) => p switch
    {
        Missing m => $"Pflichtfeld \"{m.Key}\" fehlt",
        Unknown u => $"unbekannter Schlüssel \"{u.Key}\", erwartet: {string.Join(", ", u.Expected)}",
        _ => throw new ArgumentOutOfRangeException(nameof(p)), // C# kennt keine geschlossenen Hierarchien
    };

    /// <summary>
    /// Beim Lauf nachsichtig: Der Rest läuft weiter. warn ist ein Parameter, damit Tests die Meldungen
    /// einsammeln können, ohne Console.Error umzuleiten.
    /// </summary>
    public static List<Dictionary<string, string>> UsableQueries(
        Adapter adapter, IReadOnlyList<Dictionary<string, string>> queries, Action<string> warn)
    {
        var usable = new List<Dictionary<string, string>>();
        for (var i = 0; i < queries.Count; i++)
        {
            var problems = CheckQuery(adapter.QuerySchema, queries[i]);
            if (problems.Count == 0) usable.Add(queries[i]);
            else warn($"[{adapter.Name}] Anfrage {i + 1} übersprungen: {string.Join("; ", problems.Select(Describe))}");
        }
        return usable;
    }

    /// <summary>Beim Speichern streng: Ist die Liste nicht leer, wird nichts geschrieben.</summary>
    public static List<string> ValidateForSave(Adapter adapter, IReadOnlyList<Dictionary<string, string>> queries) =>
        queries.SelectMany((q, i) => CheckQuery(adapter.QuerySchema, q).Select(p => $"Anfrage {i + 1}: {Describe(p)}")).ToList();
}
