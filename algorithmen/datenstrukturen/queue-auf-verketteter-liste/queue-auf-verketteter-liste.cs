/*
 * Queue als Hülle um die verkettete Liste (Komposition)
 * Wozu:      Eine Warteschlange (FIFO) soll nur "hinten anstellen" und "vorn wegnehmen" können. Die Queue hält
 *            die Liste als privates Feld und reicht nur diese Operationen durch, statt von ihr zu erben.
 *            (Im Alltag: System.Collections.Generic.Queue<T>.)
 * Ablauf:    1. LinkedList<T> (doppelt verkettet) ist privates, schreibgeschütztes Feld.
 *            2. Enqueue -> AddLast; Dequeue -> vorn lesen und entfernen (beides O(1)).
 *            3. Dequeue(n) prüft ZUERST, ob n Elemente da sind, und entnimmt erst dann (alles oder nichts).
 *            4. Leere Queue wirft InvalidOperationException mit klarer Meldung.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueue.java (Java, dort um die eigene Liste gebaut; die eigene
 *            Liste steht im Nachschlagewerk unter datenstrukturen/verkettete-liste)
 * Braucht:   .NET 8 (Top-Level-Statements)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

var queue = new LinkedQueue<int>();
for (int i = 1; i <= 5; i++) queue.Enqueue(i);

Check(queue.Dequeue() == 1, "FIFO: das älteste zuerst");
Check(queue.Dequeue(2).SequenceEqual(new[] { 2, 3 }), "zwei auf einmal, in Reihenfolge");

try { queue.Dequeue(3); Check(false, "nur 2 da, 3 verlangt"); }
catch (ArgumentOutOfRangeException) { }
Check(queue.Count == 2 && queue.ToString() == "[4, 5]", "fehlgeschlagenes Dequeue(n) nimmt nichts weg");

queue.Dequeue(2);
try { queue.Dequeue(); Check(false, "leere Queue muss werfen"); }
catch (InvalidOperationException) { }
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public sealed class LinkedQueue<T>
{
    // Komposition statt ": LinkedList<T>": mit Vererbung hätte die Queue auch AddFirst(), AddBefore(), RemoveLast().
    // Jeder könnte sich vordrängeln und die FIFO-Zusage wäre nichts wert.
    private readonly LinkedList<T> items = new();

    public int Count => items.Count;

    public void Enqueue(T value) => items.AddLast(value);

    public T Dequeue()
    {
        // items.First ist bei leerer Liste null; ohne die Prüfung käme eine NullReferenceException aus dem Inneren.
        if (items.First is null) throw new InvalidOperationException("Queue is empty!");
        T value = items.First.Value;
        items.RemoveFirst();
        return value;
    }

    /// Erst prüfen, dann entnehmen. Würde man n-mal Dequeue() rufen und mittendrin scheitern, wären die ersten
    /// Elemente schon weg und der Aufrufer hätte sie nie bekommen.
    public T[] Dequeue(int n)
    {
        if (n < 0 || n > items.Count)
            throw new ArgumentOutOfRangeException(nameof(n), $"Not enough elements in queue: wanted {n}, have {items.Count}");
        var result = new T[n];
        for (int i = 0; i < n; i++) result[i] = Dequeue();
        return result;
    }

    public override string ToString() => "[" + string.Join(", ", items) + "]";
}
