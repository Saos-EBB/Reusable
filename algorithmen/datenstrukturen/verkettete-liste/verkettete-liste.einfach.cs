/*
 * Verkettete Liste, Variante: einfach verkettet (Vorstufe, mit den typischen Fehlern)
 * Wozu:      Kleinste Form der verketteten Liste: jeder Knoten kennt nur seinen Nachfolger. Zeigt, warum Anhängen
 *            und hinten Entfernen hier teuer sind und welche Fehler beim ersten Versuch fast immer passieren.
 *            Das Gegenstück mit Prev-Zeiger steht in verkettete-liste.doppelt.cs.
 * Ablauf:    1. Knoten mit Value und Next; die Liste merkt sich nur head und Count.
 *            2. Anhängen: die ganze Kette bis zum letzten Knoten ablaufen (O(n)).
 *            3. Einfügen/Entfernen an idx: bis zum VORGÄNGER (idx - 1) laufen, nur er hat den Zeiger zum Umhängen.
 *            4. Hinten entfernen: den vorletzten Knoten suchen.
 * Herkunft:  eigenes Projekt (privat): LinkedList/src/MyLinkedList.java, LinkedList/src/Node.java (Java)
 * Braucht:   .NET 8 (Top-Level-Statements, nullable aktiviert)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections;
using System.Collections.Generic;

var list = new SinglyLinkedList<int>();
Check(list.ToString() == "[]", "leere Liste");
list.Add(10);
list.Add(30);
list.Insert(1, 20);   // genau zwischen 10 und 30
list.Insert(0, 5);
list.Insert(list.Count, 40);
Check(list.ToString() == "[5, 10, 20, 30, 40]", list.ToString());

Check(list.RemoveAt(2) == 20 && list.RemoveLast() == 40 && list.RemoveFirst() == 5, "entfernen");
Check(list.ToString() == "[10, 30]" && list.Count == 2, list.ToString());
Check(list.RemoveAt(1) == 30 && list.RemoveLast() == 10 && list.Count == 0, "bis leer");

try { _ = list[0]; Check(false, "list[Count] muss werfen"); }
catch (ArgumentOutOfRangeException) { }
try { list.RemoveLast(); Check(false, "leere Liste muss werfen"); }
catch (InvalidOperationException) { }
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public sealed class SinglyLinkedList<T> : IEnumerable<T>
{
    private sealed class Node
    {
        public readonly T Value;
        public Node? Next;
        public Node(T value, Node? next = null) { Value = value; Next = next; }
    }

    // SO NICHT: ein Feld "tail" anlegen und nur in manchen Methoden pflegen (das Original setzte es beim
    // Anhängen nie). Entweder in JEDER ändernden Methode nachführen oder, wie hier, weglassen.
    private Node? head;

    public int Count { get; private set; }

    /// O(n): ohne tail jedes Mal bis ans Ende laufen. n-mal anhängen kostet O(n²).
    public void Add(T value)
    {
        var node = new Node(value);
        if (head is null)
        {
            head = node;
        }
        else
        {
            Node last = head;
            while (last.Next is not null) last = last.Next;
            last.Next = node;
        }
        Count++;
    }

    /// Einfügen vor dem Element an idx; idx == Count heißt anhängen.
    public void Insert(int idx, T value)
    {
        if (idx < 0 || idx > Count) throw new ArgumentOutOfRangeException(nameof(idx));
        if (idx == 0)
        {
            head = new Node(value, head);
        }
        else
        {
            // SO NICHT: bis idx laufen. Dann steht man AUF dem Knoten idx und fügt eine Stelle zu weit hinten ein.
            // SO RICHTIG: bis idx - 1, zum Vorgänger.
            Node before = NodeAt(idx - 1);
            // Der neue Knoten bekommt before.Next, BEVOR before umgebogen wird. Andersherum wäre der Rest verloren.
            before.Next = new Node(value, before.Next);
        }
        Count++;
    }

    /// SO NICHT: "idx > Count" prüfen; dann ist idx == Count erlaubt und endet in einer NullReferenceException.
    /// Lesen und Entfernen brauchen ">=", nur Einfügen darf "== Count".
    public T this[int idx]
    {
        get { CheckIndex(idx); return NodeAt(idx).Value; }
    }

    public T RemoveFirst()
    {
        // Ausnahme statt Konsolenausgabe und null (so im Original). Der Aufrufer entscheidet, was dann passiert.
        if (head is null) throw new InvalidOperationException("List is empty");
        Node node = head;
        head = node.Next;
        Count--;
        return node.Value;
    }

    /// O(n): man braucht den VORLETZTEN Knoten, und zurücklaufen geht nicht.
    public T RemoveLast()
    {
        if (head?.Next is null) return RemoveFirst();   // leer (wirft) oder nur ein Element
        Node current = head;
        while (current.Next!.Next is not null) current = current.Next;
        T value = current.Next.Value;
        current.Next = null;
        Count--;
        return value;
    }

    public T RemoveAt(int idx)
    {
        CheckIndex(idx);
        if (idx == 0) return RemoveFirst();
        Node before = NodeAt(idx - 1);
        Node removed = before.Next!;
        before.Next = removed.Next;   // gilt auch fürs letzte Element (removed.Next ist dann null)
        Count--;
        return removed.Value;
    }

    public IEnumerator<T> GetEnumerator()
    {
        for (Node? n = head; n is not null; n = n.Next) yield return n.Value;
    }

    IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();

    /// SO NICHT: vor jedes Element ", " setzen und den Überschuss vorn wieder wegschneiden. SO RICHTIG: Join.
    public override string ToString() => "[" + string.Join(", ", this) + "]";

    private Node NodeAt(int idx)
    {
        Node node = head!;
        for (int i = 0; i < idx; i++) node = node.Next!;
        return node;
    }

    private void CheckIndex(int idx)
    {
        if (idx < 0 || idx >= Count) throw new ArgumentOutOfRangeException(nameof(idx));
    }
}
