/*
 * Erweiterbare Spiele über Handler-Interface, Registry und Zustand als Schlüssel-Wert-Dokument
 * Wozu:      Mehrere Varianten derselben Sache (hier Mini-Spiele) sollen dazukommen können, ohne dass
 *            der aufrufende Dienst oder das Datenbankschema sich ändert. Jede Variante steckt hinter
 *            demselben Interface; der Zustand liegt als Dokument (JSONB) in EINER Tabelle mit Typ-Spalte.
 * Ablauf:    1. Interface IGameHandler: CreateInitialState, ApplyMove, GetWinner, ShapeBoardUpdate.
 *            2. Jedes Spiel implementiert es und wird unter seinem GameType in der Registry angemeldet.
 *            3. Der Dienst holt zur Zeile {GameType, State} den Handler, ruft ApplyMove und speichert
 *               den neuen Zustand zurück.
 *            4. Nach außen geht nie der rohe Zustand, sondern ShapeBoardUpdate(state).
 * Herkunft:  YourBrand: backend/src/modules/(intern)/games/game-handler.interface.ts, game.registry.ts,
 *            rps.handler.ts, tictactoe.handler.ts; Begründung: backend/docs/adr/0001-(intern)
 * Braucht:   .NET 8 (C# 12). Dictionary<string, object?> steht für das, was aus einer JSONB-Spalte kommt.
 * Starten:   dotnet new console -o demo && cp handler-interface-mit-registry.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;

var registry = new GameRegistry();
registry.Register(new RpsHandler());
registry.Register(new NimHandler());
var service = new GameService(registry);

var rps = service.Start("rps");
var first = service.Move(rps, Role.Initiator, new() { ["choice"] = "rock" });
Check(first["Initiator"] is null, "erste Wahl bleibt verdeckt");
Check(ThrowsInvalid(() => service.Move(rps, Role.Initiator, new() { ["choice"] = "paper" })), "zweimal ziehen");
var second = service.Move(rps, Role.Target, new() { ["choice"] = "scissors" });
Check((string?)second["Initiator"] == "rock" && rps.Winner == "Initiator", "aufgedeckt, Sieger steht");

var nim = service.Start("nim");
Check(ThrowsInvalid(() => service.Move(nim, Role.Target, new() { ["take"] = 1 })), "falscher Spieler");
Check(ThrowsInvalid(() => service.Move(nim, Role.Initiator, new() { ["take"] = 4 })), "zu viele");
service.Move(nim, Role.Initiator, new() { ["take"] = 3 });
service.Move(nim, Role.Target, new() { ["take"] = 1 });
service.Move(nim, Role.Initiator, new() { ["take"] = 3 });
Check(nim.Winner == "Initiator", "letztes Holz gewinnt");
Console.WriteLine("ok");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

static bool ThrowsInvalid(Action action)
{
    try { action(); return false; }
    catch (InvalidMoveException) { return true; }
}

public enum Role { Initiator, Target }

public sealed record MoveResult(Dictionary<string, object?> NewState, bool Finished);

public sealed class InvalidMoveException(string message) : Exception(message);

public interface IGameHandler
{
    string GameType { get; }
    Dictionary<string, object?> CreateInitialState();
    /// <summary>Rein: ändert state nicht, liefert einen neuen. Wirft InvalidMoveException.</summary>
    MoveResult ApplyMove(IReadOnlyDictionary<string, object?> state, IReadOnlyDictionary<string, object?> move, Role role);
    /// <summary>null = unentschieden oder noch offen.</summary>
    Role? GetWinner(IReadOnlyDictionary<string, object?> state);
    /// <summary>Momentaufnahme, die an alle gehen darf (auch Zuschauer).</summary>
    Dictionary<string, object?> ShapeBoardUpdate(IReadOnlyDictionary<string, object?> state);
}

public sealed class GameRegistry
{
    private readonly Dictionary<string, IGameHandler> _handlers = new();

    public void Register(IGameHandler handler)
    {
        // TryAdd liefert false, wenn der Schlüssel belegt ist. Doppelt = Verdrahtungsfehler, sofort melden.
        if (!_handlers.TryAdd(handler.GameType, handler))
            throw new InvalidOperationException($"Doppelter Spieltyp: {handler.GameType}");
    }

    public IGameHandler Get(string gameType) =>
        _handlers.TryGetValue(gameType, out var handler)
            ? handler
            : throw new ArgumentException($"Unbekannter Spieltyp: {gameType}");
    // Mit dem DI-Container von ASP.NET: alle Handler als IGameHandler registrieren und
    // IEnumerable<IGameHandler> in den Konstruktor der Registry geben lassen.
}

// ---- Spiel 1: Schere-Stein-Papier (beide ziehen verdeckt) ----
public sealed class RpsHandler : IGameHandler
{
    private static readonly Dictionary<string, string> Beats = new()
    {
        ["rock"] = "scissors", ["paper"] = "rock", ["scissors"] = "paper",
    };

    public string GameType => "rps";

    public Dictionary<string, object?> CreateInitialState() => new() { ["Initiator"] = null, ["Target"] = null };

    public MoveResult ApplyMove(IReadOnlyDictionary<string, object?> state, IReadOnlyDictionary<string, object?> move, Role role)
    {
        // Der Zug kommt vom Client: Typ und Wert prüfen.
        if (!move.TryGetValue("choice", out var raw) || raw is not string choice || !Beats.ContainsKey(choice))
            throw new InvalidMoveException("Unbekannte Wahl");
        if (state[role.ToString()] is not null) throw new InvalidMoveException("Schon gezogen");
        var next = new Dictionary<string, object?>(state) { [role.ToString()] = choice };  // Kopie
        return new MoveResult(next, next["Initiator"] is not null && next["Target"] is not null);
    }

    public Role? GetWinner(IReadOnlyDictionary<string, object?> state)
    {
        if (state["Initiator"] is not string i || state["Target"] is not string t || i == t) return null;
        return Beats[i] == t ? Role.Initiator : Role.Target;
    }

    public Dictionary<string, object?> ShapeBoardUpdate(IReadOnlyDictionary<string, object?> state)
    {
        // Solange nur einer gezogen hat, darf dessen Wahl nicht hinaus, sonst liest der Zweite mit.
        var both = state["Initiator"] is not null && state["Target"] is not null;
        return new()
        {
            ["BothSubmitted"] = both,
            ["Initiator"] = both ? state["Initiator"] : null,
            ["Target"] = both ? state["Target"] : null,
        };
    }
}

// ---- Spiel 2: Nim (abwechselnd 1-3 Hölzer nehmen, wer das letzte nimmt, gewinnt) ----
public sealed class NimHandler : IGameHandler
{
    public string GameType => "nim";

    public Dictionary<string, object?> CreateInitialState() =>
        new() { ["Left"] = 7, ["Turn"] = Role.Initiator, ["LastMover"] = null };

    public MoveResult ApplyMove(IReadOnlyDictionary<string, object?> state, IReadOnlyDictionary<string, object?> move, Role role)
    {
        var left = (int)state["Left"]!;
        if ((Role)state["Turn"]! != role) throw new InvalidMoveException("Nicht am Zug");
        if (!move.TryGetValue("take", out var raw) || raw is not int take || take < 1 || take > 3 || take > left)
            throw new InvalidMoveException("1 bis 3 Hölzer, höchstens so viele wie da sind");
        var other = role == Role.Initiator ? Role.Target : Role.Initiator;
        var next = new Dictionary<string, object?> { ["Left"] = left - take, ["Turn"] = other, ["LastMover"] = role };
        return new MoveResult(next, left - take == 0);
    }

    public Role? GetWinner(IReadOnlyDictionary<string, object?> state) =>
        (int)state["Left"]! == 0 ? (Role?)state["LastMover"] : null;

    public Dictionary<string, object?> ShapeBoardUpdate(IReadOnlyDictionary<string, object?> state) =>
        new() { ["Left"] = state["Left"], ["Turn"] = state["Turn"] };
}

/// <summary>Steht für eine Tabellenzeile: game_type text, state jsonb, winner text.</summary>
public sealed class GameRow(string gameType, Dictionary<string, object?> state)
{
    public string GameType { get; } = gameType;
    public Dictionary<string, object?> State { get; set; } = state;
    public string? Winner { get; set; }  // "Initiator", "Target", "draw" oder null
}

/// <summary>Der Dienst kennt nur das Interface.</summary>
public sealed class GameService(GameRegistry registry)
{
    public GameRow Start(string gameType) => new(gameType, registry.Get(gameType).CreateInitialState());

    public Dictionary<string, object?> Move(GameRow row, Role role, Dictionary<string, object?> move)
    {
        if (row.Winner is not null) throw new InvalidMoveException("Spiel ist beendet");
        var handler = registry.Get(row.GameType);
        var result = handler.ApplyMove(row.State, move, role);
        // Echte DB: Lesen und Schreiben in einer Transaktion mit SELECT ... FOR UPDATE.
        row.State = result.NewState;
        if (result.Finished) row.Winner = handler.GetWinner(row.State)?.ToString() ?? "draw";
        return handler.ShapeBoardUpdate(row.State);
    }
}
