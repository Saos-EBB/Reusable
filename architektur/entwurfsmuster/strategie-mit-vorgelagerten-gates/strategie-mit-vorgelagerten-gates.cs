/*
 * Strategie-Muster: deterministische Gates zuerst, dann austauschbare Strategie, Dreiwert-Urteil
 * Wozu:      Eine Entscheidung ("passt diese Stellenanzeige?") kann billig per Regex oder teuer per
 *            Sprachmodell getroffen werden. Beide Wege sollen austauschbar sein und dasselbe Ergebnis
 *            liefern; eindeutige Fälle sollen den teuren Weg nicht erreichen; und ein Fehler darf nie
 *            dazu führen, dass etwas still aussortiert wird.
 * Ablauf:    1. Decide() prüft zuerst deterministische Gates (Ausschlusswörter im Titel).
 *               Treffer -> sofort FilteredOut, die Strategie wird nicht aufgerufen.
 *            2. Sonst ruft Decide() die gewählte IFilterStrategy auf (Regex oder Modell).
 *            3. Jede Strategie liefert dieselbe Decision: Matched | Uncertain | FilteredOut (+ Grund).
 *            4. Die Modell-Strategie lässt das Modell nur Einzelkriterien mit Ja/Nein/Unsicher
 *               beantworten; die Abbildung auf die Entscheidung macht Code (MapJudgment).
 *            5. Ungültige Antwort oder Fehler -> Uncertain (Prüfstapel), nie Ablehnung.
 * Herkunft:  eigenes Projekt (privat): lib/filter-decide.ts, lib/filter-types.ts, lib/filter-regex.ts,
 *            lib/filter-nimble.ts, lib/filter-judgment.ts, lib/title-filter.ts;
 *            eigenes Projekt (privat)/tools/scrape-to-mail: lib/filter-decide.ts, lib/filter-llm.ts
 * Braucht:   .NET 8 (C# 12). Das Modell ist hier eine eingesetzte Funktion.
 * Starten:   dotnet new console -o demo && cp strategie-mit-vorgelagerten-gates.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

var calls = 0;
var answers = new Queue<object>();
Func<Posting, IReadOnlyDictionary<string, string>> fakeJudge = _ =>
{
    calls++;
    var next = answers.Dequeue();
    if (next is Exception e) throw e;
    return (IReadOnlyDictionary<string, string>)next;
};
var model = Filter.Resolve("model", fakeJudge);

// 1. Gate greift: das Modell wird nicht aufgerufen.
Check(Filter.Decide(new("Senior Developer", ""), model).Status == Status.FilteredOut && calls == 0, "Gate spart den Aufruf");

// 2. Gültige Antwort -> Code bildet ab.
answers.Enqueue(new Dictionary<string, string> { ["relevantRole"] = "ja", ["needsSeniorExperience"] = "nein" });
Check(Filter.Decide(new("Developer", ""), model).Status == Status.Matched, "matched");
answers.Enqueue(new Dictionary<string, string> { ["relevantRole"] = "ja", ["needsSeniorExperience"] = "unsicher" });
Check(Filter.Decide(new("Developer", ""), model).Status == Status.Uncertain, "unsicher bleibt unsicher");

// 3. Erst kaputt, dann gültig: der zweite Versuch zählt.
calls = 0;
answers.Enqueue(new Dictionary<string, string> { ["relevantRole"] = "vielleicht" });
answers.Enqueue(new Dictionary<string, string> { ["relevantRole"] = "nein", ["needsSeniorExperience"] = "nein" });
Check(Filter.Decide(new("Koch", ""), model).Status == Status.FilteredOut && calls == 2, "wiederholt");

// 4. Zweimal Fehler -> Uncertain, nie FilteredOut.
answers.Enqueue(new TimeoutException("Verbindung weg"));
answers.Enqueue(new Dictionary<string, string>());
Check(Filter.Decide(new("Developer", ""), model).Status == Status.Uncertain, "Fehler lehnt nie ab");

// 5. Dieselbe Decision-Form aus der Regex-Strategie.
var regex = Filter.Resolve("regex", fakeJudge);
Check(Filter.Decide(new("Dev", "Mindestens 5 Jahre Erfahrung"), regex).Status == Status.FilteredOut, "regex lehnt ab");
Check(Filter.Decide(new("Dev", "Junior willkommen"), regex).Status == Status.Matched, "regex matched");
Check(Filter.Decide(new("Dev", "Wir suchen dich"), regex).Status == Status.Uncertain, "regex unsicher");
Console.WriteLine("ok");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

public sealed record Posting(string Title, string Text);

public enum Status { Matched, Uncertain, FilteredOut }

// Dieses Urteil getrennt vom Arbeitsstatus des Datensatzes speichern, sonst überschreibt der
// nächste Arbeitsschritt, warum etwas im Stapel gelandet ist.
public sealed record Decision(Status Status, string? RejectedBy = null);

public interface IFilterStrategy
{
    Decision Decide(Posting posting);
}

public enum Tri { Ja, Nein, Unsicher }

public sealed record Judgment(Tri RelevantRole, Tri NeedsSeniorExperience);

// ---------- Strategie 1: Regex ----------
public sealed partial class RegexStrategy : IFilterStrategy
{
    // [GeneratedRegex] erzeugt den Regex-Code zur Übersetzungszeit (schneller Start, keine Laufzeit-Kompilierung).
    [GeneratedRegex(@"mindestens (\d+) jahre", RegexOptions.IgnoreCase)]
    private static partial Regex Years();

    [GeneratedRegex(@"\bjunior\b|berufseinsteiger", RegexOptions.IgnoreCase)]
    private static partial Regex Junior();

    public Decision Decide(Posting posting)
    {
        var years = Years().Match(posting.Text);
        if (years.Success && int.Parse(years.Groups[1].Value) >= 3)
            return new(Status.FilteredOut, $"Erfahrung: '{years.Value}'");
        if (Junior().IsMatch(posting.Text)) return new(Status.Matched);
        // Die Regex-Strategie lehnt nur ab, was sie SICHER erkennt. Alles andere ist Uncertain.
        return new(Status.Uncertain);
    }
}

// ---------- Strategie 2: Modell urteilt über Einzelkriterien, Code entscheidet ----------
/// <param name="judge">Schickt den Text ans Modell; hereingereicht, damit Tests kein Modell brauchen.</param>
public sealed class ModelStrategy(Func<Posting, IReadOnlyDictionary<string, string>> judge, int retries = 1) : IFilterStrategy
{
    public Decision Decide(Posting posting)
    {
        for (var attempt = 0; attempt <= retries; attempt++)
        {
            try
            {
                if (ParseJudgment(judge(posting)) is { } judgment) return MapJudgment(judgment);
            }
            catch (Exception)
            {
                // Netz- oder Serverfehler: wie ungültige Antwort behandeln. In echt loggen.
            }
        }
        return MapJudgment(null);
    }

    /// <summary>Die Antwort eines Modells ist fremde Eingabe: strikt prüfen.</summary>
    public static Judgment? ParseJudgment(IReadOnlyDictionary<string, string> raw) =>
        TryTri(raw, "relevantRole", out var role) && TryTri(raw, "needsSeniorExperience", out var experience)
            ? new Judgment(role, experience)
            : null;

    private static bool TryTri(IReadOnlyDictionary<string, string> raw, string key, out Tri value)
    {
        value = default;
        // Fallstrick: Enum.TryParse nimmt auch Zahlen an ("7" -> (Tri)7). Deshalb zusätzlich IsDefined.
        return raw.TryGetValue(key, out var text)
               && Enum.TryParse(text, ignoreCase: true, out value)
               && Enum.IsDefined(value);
    }

    /// <summary>Kriterien -> Entscheidung, rein. Das Modell sagt nie "ablehnen", es beantwortet Fragen.</summary>
    public static Decision MapJudgment(Judgment? j) => j switch
    {
        null => new(Status.Uncertain),  // nie wegen eines Fehlers ablehnen
        { RelevantRole: Tri.Nein } => new(Status.FilteredOut, "Rolle passt nicht"),
        { NeedsSeniorExperience: Tri.Ja } => new(Status.FilteredOut, "Erfahrung gefordert"),
        { RelevantRole: Tri.Ja, NeedsSeniorExperience: Tri.Nein } => new(Status.Matched),
        _ => new(Status.Uncertain),
    };
}

public static class Filter
{
    private static readonly string[] HardExclude = { "senior", "lead", "principal" };

    // ---------- Gate: billig, deterministisch, für alle Strategien gleich ----------
    public static Decision? TitleGate(string title)
    {
        // In Wörter zerlegen, dann Contains pro Wort: findet Zusammensetzungen ("Seniorentwickler").
        var tokens = Regex.Split(title.ToLowerInvariant(), "[^a-zäöüß]+");
        var term = HardExclude.FirstOrDefault(t => tokens.Any(token => token.Contains(t)));
        return term is null ? null : new(Status.FilteredOut, $"Titel enthält '{term}'");
    }

    // ---------- Orchestrator ----------
    // ?? wertet die rechte Seite nur aus, wenn das Gate null liefert: die Strategie läuft sonst nicht.
    public static Decision Decide(Posting posting, IFilterStrategy strategy) =>
        TitleGate(posting.Title) ?? strategy.Decide(posting);

    public static IFilterStrategy Resolve(string mode, Func<Posting, IReadOnlyDictionary<string, string>> judge) => mode switch
    {
        "regex" => new RegexStrategy(),
        "model" => new ModelStrategy(judge),
        _ => throw new ArgumentException($"Ungültiger Modus '{mode}'. Erlaubt: regex, model"),
    };
}
