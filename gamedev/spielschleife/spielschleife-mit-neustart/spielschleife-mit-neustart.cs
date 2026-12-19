/*
 * Äußere Spielschleife: Aufbau, Partie, Zurücksetzen, nochmal?
 *
 * Wozu:      Gerüst für jedes Konsolenspiel, das man mehrmals hintereinander spielen kann, ohne das Programm neu zu
 *            starten. Trennt, was einmal passiert (Daten laden), was pro Partie passiert (Auswahl, Kampf) und was
 *            zwischen zwei Partien wieder auf Anfang muss.
 * Ablauf:    1. Einmal vor der Schleife: Daten laden.
 *            2. Äußere Schleife, solange der Spieler weiterspielen will:
 *               a) Auswahl treffen, Gegner würfeln.
 *               b) Partie spielen (innere Schleife: bis jemand gewonnen hat ODER die Runden aufgebraucht sind).
 *               c) Zustand der Partie zurücksetzen, auch wenn die Partie mit einer Ausnahme endete.
 *               d) Fragen, ob es weitergeht.
 * Herkunft:  eigenes Projekt (privat): src/Logik/GameEngine.java, src/Main.java; eigenes Projekt (privat): MasterMind/MasterMind.java (main)
 *            (Java; hier nach C# übertragen). Anders als im Original spielt die Partie mit KOPIEN der Figuren
 *            aus dem Datenbestand, statt die Bestandsobjekte nach dem Kampf zu heilen.
 * Braucht:   .NET 8, C# 12.
 * Starten:   dotnet new console -o gameloop && diese Datei als Program.cs hineinkopieren && dotnet run --project gameloop
 *            dotnet run --project gameloop -- play    (spielen im Terminal)
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */

using System;
using System.Collections.Generic;
using System.Linq;

// ---------------------------------------------------------------- Demo (Top-Level-Anweisungen müssen vor den Typen stehen)
if (args.Length > 0 && args[0] == "play")
{
    // Console.ReadLine liefert null, wenn die Eingabe zu Ende ist (Strg+D / Strg+Z).
    new GameLoop(Console.ReadLine, Console.WriteLine, new Random()).Run();
    return;
}

// Figur 1, nochmal; ungültig, dann Zufall, unklare Antwort, nochmal; Figur 3, Schluss.
var inputs = new Queue<string>(["1", "j", "9", "z", "vielleicht", "ja", "3", "n"]);
var output = new List<string>();
var game = new GameLoop(() => inputs.Count > 0 ? inputs.Dequeue() : null, output.Add, new Random(42));
game.Run();

Require(game.LoadCount == 1, "Daten nur einmal geladen");
Require(game.Results.Count == 3, "drei Partien gespielt");
Require(inputs.Count == 0, "alle Eingaben verbraucht");
Require(game.Status == "", "Partie-Zustand zurückgesetzt");
Require(output.Contains("Bitte 1-3 oder z.") && output.Contains("Bitte j oder n."), "ungültige Eingaben werden nachgefragt");
Require(output[^1] == "Bis bald.", "sauberes Ende");

// Der Datenbestand bleibt unberührt: eine veränderte Kopie ändert die Vorlage nicht.
FighterTemplate template = game.LoadRoster()[0];
template.Spawn().Hp = 1;
Require(template.Spawn().Hp == template.MaxHp, "neue Kopie hat volle Lebenspunkte");

// Rundengrenze: zwei Figuren, die sich kaum schaden, enden unentschieden statt endlos.
Require(game.Battle(new Fighter("A", 1, 1000), new Fighter("B", 1, 1000)) == Result.Draw, "Runden aufgebraucht");

// Eingabe bricht mitten in der Auswahl ab: die Schleife endet ohne Ausnahme.
var cut = new GameLoop(() => null, _ => { }, new Random(1));
cut.Run();
Require(cut.Results.Count == 0, "keine Partie ohne Auswahl");

Console.WriteLine($"demo ok: {string.Join(", ", game.Results)}, einmal geladen, Zustand zurückgesetzt");

static void Require(bool ok, string what) { if (!ok) throw new Exception("fehlgeschlagen: " + what); }

// ---------------------------------------------------------------- Muster
/// <summary>Vorlage im Datenbestand. Ein record ist unveränderlich: eine Partie kann sie gar nicht beschädigen.</summary>
public record FighterTemplate(string Name, int MaxHp, int Attack)
{
    public Fighter Spawn() => new(Name, Attack, MaxHp);
}

/// <summary>Figur in einer laufenden Partie. Lebt nur so lange wie die Partie.</summary>
public sealed class Fighter(string name, int attack, int hp)
{
    public string Name { get; } = name;
    public int Attack { get; } = attack;
    public int Hp { get; set; } = hp;
}

public enum Result { Win, Loss, Draw }

// Eingabe, Ausgabe und Zufall kommen von außen: im Spiel die Konsole, im Test feste Werte.
// readLine liefert null, wenn die Eingabe zu Ende ist.
public sealed class GameLoop(Func<string?> readLine, Action<string> print, Random random)
{
    private const int MaxRounds = 20;

    public int LoadCount { get; private set; }                  // nur für die Prüfung
    public List<Result> Results { get; } = [];
    public string Status { get; private set; } = "";            // Zustand, der zur Partie gehört und danach weg muss

    // Im echten Spiel liest das eine Datei. Pfade relativ zum Arbeitsverzeichnis brechen, sobald man aus einem anderen
    // Ordner startet; besser relativ zum Programm: Path.Combine(AppContext.BaseDirectory, "fighters.json").
    public List<FighterTemplate> LoadRoster()
    {
        LoadCount++;
        return [new("Glutkatze", 30, 9), new("Moosbär", 42, 6), new("Sturmfink", 24, 12)];
    }

    public void Run()
    {
        List<FighterTemplate> roster = LoadRoster();            // 1. einmal, VOR der Schleife
        bool again = true;
        while (again)
        {
            FighterTemplate? chosen = Choose(roster);
            if (chosen is null) return;                         // Eingabe zu Ende
            FighterTemplate rolled = roster[random.Next(roster.Count)];
            try
            {
                Result result = Battle(chosen.Spawn(), rolled.Spawn());   // frische Kopien je Partie
                Results.Add(result);
                print($"Ergebnis: {result}");
            }
            finally
            {
                Status = "";                                    // Zurücksetzen auch nach einer Ausnahme in der Partie
            }
            again = AskYesNo("Nochmal? (j/n)");
        }
        print("Bis bald.");
    }

    // Innere Schleife. Die Bedingung trennt die zwei Gründe fürs Ende: jemand ist besiegt ODER die Runden sind
    // aufgebraucht. Danach wird ausgewertet, welcher Grund es war.
    public Result Battle(Fighter player, Fighter opponent)
    {
        Status = $"{player.Name} gegen {opponent.Name}";
        print(Status);
        int round = 0;
        while (player.Hp > 0 && opponent.Hp > 0 && round < MaxRounds)
        {
            opponent.Hp -= random.Next(1, player.Attack + 1);   // obere Grenze ist bei Random.Next ausgeschlossen
            if (opponent.Hp > 0) player.Hp -= random.Next(1, opponent.Attack + 1);
            round++;
        }
        return opponent.Hp <= 0 ? Result.Win : player.Hp <= 0 ? Result.Loss : Result.Draw;
    }

    // Auswahl mit Wiederholung bei ungültiger Eingabe. null = Eingabe zu Ende.
    private FighterTemplate? Choose(List<FighterTemplate> roster)
    {
        while (true)
        {
            print(string.Join("\n", roster.Select((f, i) => $"  {i + 1}. {f.Name}").Prepend("Wähle deine Figur:").Append("  z. Zufall")));
            string? line = readLine();
            if (line is null) return null;
            string text = line.Trim().ToLowerInvariant();
            if (text == "z") return roster[random.Next(roster.Count)];
            // TryParse statt Parse: keine Ausnahme bei Buchstaben, das Ergebnis sagt, ob es eine Zahl war.
            if (int.TryParse(text, out int number) && number >= 1 && number <= roster.Count) return roster[number - 1];
            print($"Bitte 1-{roster.Count} oder z.");
        }
    }

    // Nur klare Antworten zählen. Alles andere wird nochmal gefragt, statt still als "nein" zu gelten.
    private bool AskYesNo(string question)
    {
        while (true)
        {
            print(question);
            switch (readLine()?.Trim().ToLowerInvariant())
            {
                case null: return false;                        // Eingabe zu Ende: aufhören statt endlos fragen
                case "j" or "ja" or "y": return true;
                case "n" or "nein": return false;
                default: print("Bitte j oder n."); break;
            }
        }
    }
}
