/*
 * Verkettete Liste, Variante: doppelt verkettet mit head/tail (generisch)
 * Wozu:      Liste, bei der Einfügen und Entfernen an beiden Enden O(1) kostet, weil jeder Knoten Vorgänger und
 *            Nachfolger kennt. Im Alltag nimmt man LinkedList<T>; das hier ist zum Verstehen.
 *            Die einfache Vorstufe steht in verkettete-liste.einfach.cs.
 * Ablauf:    1. Knoten mit Value, Prev, Next; die Liste merkt sich head, tail und Count.
 *            2. Anhängen: neuen Knoten hinter tail hängen, tail weiterrücken.
 *            3. Einfügen/Entfernen in der Mitte: Knoten vom näheren Ende aus suchen, Zeiger umhängen.
 *            4. Ränder gesondert behandeln: leere Liste, Index 0, Index Count, letztes Element.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyDoubleLinkedList.java, datastructures/Node.java (Java)
 * Braucht:   .NET 8 (Top-Level-Statements, nullable aktiviert)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections;
using System.Collections.Generic;

var list = new DoublyLinkedList<string>();
list.Add("b");
list.Add("d");
list.Insert(0, "a");
list.Insert(2, "c");
list.Insert(list.Count, "e");
Check(string.Join(",", list) == "a,b,c,d,e", "vorwärts");
Check(string.Join(",", list.Reversed()) == "e,d,c,b,a", "prev-Zeiger stimmen");
Check(list[1] == "b" && list[3] == "d", "Indexer von beiden Seiten");

Check(list.RemoveAt(2) == "c", "Mitte entfernen");
Check(list.RemoveFirst() == "a" && list.RemoveLast() == "e", "Ränder entfernen");
Check(string.Join(",", list.Reversed()) == "d,b", "nach dem Entfernen");

list.RemoveAt(1);
list.RemoveAt(0);   // letztes Element
Check(list.Count == 0, "leer");
list.Add("x");      // nach dem Leeren wieder benutzbar
Check(string.Join(",", list.Reversed()) == "x", "tail nach dem Leeren richtig");

try { _ = list[1]; Check(false, "list[Count] muss werfen"); }
catch (ArgumentOutOfRangeException) { }
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public sealed class DoublyLinkedList<T> : IEnumerable<T>
{
    // Privat verschachtelt: Knoten gehen nie nach außen, sonst kann ein Aufrufer an Next/Prev drehen,
    // ohne dass Count es merkt.
    private sealed class Node
    {
        public T Value;
        public Node? Prev, Next;
        public Node(T value) => Value = value;
    }

    private Node? head, tail;

    public int Count { get; private set; }

    /// Hinten anhängen, O(1) dank tail.
    public void Add(T value)
    {
        var node = new Node(value) { Prev = tail };
        if (tail is null) head = node;   // leere Liste: der Knoten ist Anfang UND Ende
        else tail.Next = node;
        tail = node;
        Count++;
    }

    /// Einfügen vor dem Element an idx; idx == Count heißt anhängen.
    public void Insert(int idx, T value)
    {
        if (idx < 0 || idx > Count) throw new ArgumentOutOfRangeException(nameof(idx));
        if (idx == Count) { Add(value); return; }   // deckt auch die leere Liste ab
        Node after = NodeAt(idx);
        var node = new Node(value) { Prev = after.Prev, Next = after };
        if (after.Prev is null) head = node;        // ganz vorn: kein Vorgänger, head rückt um
        else after.Prev.Next = node;
        after.Prev = node;
        Count++;
    }

    public T this[int idx]
    {
        get { CheckIndex(idx); return NodeAt(idx).Value; }
    }

    public T RemoveFirst()
    {
        if (head is null) throw new InvalidOperationException("List is empty");
        Node node = head;
        head = node.Next;
        if (head is null) tail = null;   // letztes Element entfernt: head UND tail müssen null werden
        else head.Prev = null;
        Count--;
        return node.Value;
    }

    public T RemoveLast()
    {
        if (tail is null) throw new InvalidOperationException("List is empty");
        Node node = tail;
        tail = node.Prev;
        if (tail is null) head = null;
        else tail.Next = null;
        Count--;
        return node.Value;
    }

    public T RemoveAt(int idx)
    {
        CheckIndex(idx);
        if (idx == 0) return RemoveFirst();          // Ränder an die Spezialfälle abgeben,
        if (idx == Count - 1) return RemoveLast();   // danach hat der Knoten sicher zwei Nachbarn
        Node node = NodeAt(idx);
        node.Prev!.Next = node.Next;
        node.Next!.Prev = node.Prev;
        Count--;
        return node.Value;
    }

    public IEnumerator<T> GetEnumerator()
    {
        for (Node? n = head; n is not null; n = n.Next) yield return n.Value;
    }

    IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();

    /// Läuft über die Prev-Zeiger. Als Probe: fehlt irgendwo ein Prev-Zeiger, stimmt nur noch vorwärts.
    public IEnumerable<T> Reversed()
    {
        for (Node? n = tail; n is not null; n = n.Prev) yield return n.Value;
    }

    /// Vom näheren Ende loslaufen: höchstens Count/2 Schritte.
    private Node NodeAt(int idx)
    {
        Node node;
        if (idx < Count / 2)
        {
            node = head!;
            for (int i = 0; i < idx; i++) node = node.Next!;
        }
        else
        {
            node = tail!;
            for (int i = Count - 1; i > idx; i--) node = node.Prev!;
        }
        return node;
    }

    private void CheckIndex(int idx)
    {
        if (idx < 0 || idx >= Count) throw new ArgumentOutOfRangeException(nameof(idx));
    }
}
