/*
 * Test-Grundgerüst in C# (xUnit): frisches Objekt je Test, Grundzusicherungen
 *
 * Wozu:      Grundgerüst einer Testklasse. Jeder Test prüft genau ein Verhalten und bekommt ein eigenes,
 *            frisches Objekt, damit kein Test vom Ergebnis eines anderen abhängt.
 *            Entspricht JUnit 5: @BeforeEach = Konstruktor der Testklasse, @Test = [Fact],
 *            @DisplayName = [Fact(DisplayName = "...")].
 * Ablauf:    1. xUnit legt für JEDEN Test eine neue Instanz der Testklasse an; der Konstruktor ist das Setup.
 *            2. Pro Verhalten eine [Fact]-Methode: vorbereiten, ausführen, zusichern.
 *            3. Normalfälle: Größe nach Einfügen, Reihenfolge beim Entnehmen, mehrere entnehmen.
 *            4. Randfälle ausdrücklich: leere Queue, null, nicht vorhandener Eintrag, Groß-/Kleinschreibung.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueueTest.java
 *            java-learning: ausbildung-uebungen/src/test/java/PM/PMTest.java (dort Java/JUnit 5)
 * Braucht:   .NET 8 SDK, xunit 2.x (Projekt anlegen mit `dotnet new xunit`)
 * Starten:   dotnet new xunit -o QueueTests && Datei dorthin kopieren (UnitTest1.cs löschen) && dotnet test
 * Geprüft:   ja, am 2026-11-25 mit dotnet 8 und xunit (`dotnet new xunit`, Befehl oben): 8 Tests bestanden
 *
 * Fallstricke:
 * - `Assert.Equal(erwartet, tatsächlich)`: Reihenfolge einhalten, sonst ist die Fehlermeldung verdreht.
 *   xUnit 2 hat bei Assert.Equal KEIN Meldungs-Argument; die Aussage gehört in den Testnamen.
 * - Aufräumen nach jedem Test: Testklasse implementiert IDisposable, Dispose() ist das @AfterEach.
 * - Geteilter Zustand über `static`-Felder macht das Ergebnis von der Reihenfolge abhängig.
 * - `Assert.Throws<T>` verlangt GENAU diesen Typ; für "T oder abgeleitet" gibt es `Assert.ThrowsAny<T>`.
 * - NUnit/MSTest: dort gibt es das Setup als Attribut ([SetUp] bzw. [TestInitialize]) und [Test]/[TestMethod].
 *   Achtung NUnit: eine Instanz der Klasse für alle Tests, Felder also wirklich in [SetUp] neu setzen.
 */

using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;

// ---- Code unter Test ------------------------------------------------------------------------------------

/// <summary>Warteschlange für Namen: vorne entnehmen, hinten anstellen.</summary>
public class NameQueue
{
    private readonly List<string> _items = new();

    public void Enqueue(string name) => _items.Add(name);

    public string Dequeue()
    {
        if (_items.Count == 0) throw new InvalidOperationException("queue is empty");
        var first = _items[0];
        _items.RemoveAt(0);
        return first;
    }

    public string[] Dequeue(int count) => Enumerable.Range(0, count).Select(_ => Dequeue()).ToArray();

    /// <summary>Entfernt alle Einträge mit diesem Namen, Groß-/Kleinschreibung egal. null/Unbekanntes: nichts tun.</summary>
    public void Remove(string? name)
    {
        if (name is null) return;
        _items.RemoveAll(item => string.Equals(item, name, StringComparison.OrdinalIgnoreCase));
    }

    public int Count => _items.Count;

    /// <summary>Kopie, damit Aufrufer (auch Tests) den inneren Zustand nicht verändern können.</summary>
    public IReadOnlyList<string> Items() => _items.ToList();
}

// ---- Tests ----------------------------------------------------------------------------------------------

public class NameQueueTests
{
    private readonly NameQueue _queue;

    // Läuft vor jedem einzelnen Test, weil xUnit die Klasse je Test neu instanziiert.
    public NameQueueTests()
    {
        _queue = new NameQueue();
    }

    [Fact(DisplayName = "Einfügen erhöht die Größe")]
    public void EnqueueIncreasesCount()
    {
        _queue.Enqueue("Ada");
        _queue.Enqueue("Bob");

        Assert.Equal(2, _queue.Count);
    }

    [Fact(DisplayName = "Entnommen wird, wer zuerst kam")]
    public void DequeueReturnsOldestFirst()
    {
        _queue.Enqueue("Ada");
        _queue.Enqueue("Bob");

        var first = _queue.Dequeue();

        Assert.Equal("Ada", first);
        Assert.Equal(1, _queue.Count);
    }

    [Fact(DisplayName = "Mehrere entnehmen liefert ein Array in Einfüge-Reihenfolge")]
    public void DequeueManyReturnsArrayInOrder()
    {
        _queue.Enqueue("Ada");
        _queue.Enqueue("Bob");
        _queue.Enqueue("Cy");

        // Assert.Equal vergleicht Arrays und Listen elementweise, ein eigenes ArrayEquals braucht es nicht.
        Assert.Equal(new[] { "Ada", "Bob" }, _queue.Dequeue(2));
        Assert.Equal(1, _queue.Count);
    }

    [Fact(DisplayName = "Entnehmen aus leerer Queue wirft")]
    public void DequeueOnEmptyThrows()
    {
        // Aufruf als Lambda, sonst fliegt die Ausnahme, bevor Assert.Throws sie fangen kann.
        Assert.Throws<InvalidOperationException>(() => _queue.Dequeue());
    }

    [Fact(DisplayName = "Entfernen ignoriert Groß-/Kleinschreibung")]
    public void RemoveIsCaseInsensitive()
    {
        _queue.Enqueue("Ada");

        _queue.Remove("ADA");

        Assert.Empty(_queue.Items());
    }

    [Fact(DisplayName = "Entfernen eines unbekannten Namens ändert nichts")]
    public void RemoveUnknownChangesNothing()
    {
        _queue.Enqueue("Ada");

        _queue.Remove("Zoe");

        Assert.Equal(new[] { "Ada" }, _queue.Items());
    }

    [Fact(DisplayName = "Entfernen von null stürzt nicht ab und ändert nichts")]
    public void RemoveNullDoesNotThrow()
    {
        _queue.Enqueue("Ada");

        // Record.Exception ist das Gegenstück zu assertDoesNotThrow: fängt und gibt die Ausnahme zurück.
        var error = Record.Exception(() => _queue.Remove(null));

        Assert.Null(error);
        Assert.Equal(1, _queue.Count);
    }

    [Fact(DisplayName = "Jeder Test beginnt mit leerer Queue")]
    public void StartsEmpty()
    {
        // Wäre die Queue zwischen den Tests geteilt, stünde hier je nach Reihenfolge etwas anderes.
        Assert.Equal(0, _queue.Count);
    }
}
