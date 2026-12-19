/*
 * Stack auf wachsendem Array
 * Wozu:      Stapel (LIFO) für double-Werte, wie ihn ein UPN-Rechner braucht: Push, Pop, Peek und ein Blick auf
 *            tiefere Ebenen, ohne sie zu entfernen (das kann Stack<T> aus der Standardbibliothek nicht direkt).
 * Ablauf:    1. Werte liegen in einem Array; das oberste Element steht bei Count - 1.
 *            2. Push: bei vollem Array verdoppeln, dann hinten anfügen.
 *            3. Pop: Zähler herunterzählen und den Wert zurückgeben (nichts verschieben).
 *            4. Peek(i): von oben zählen, also Index Count - 1 - i.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyStack.java (Java, hier nach C# übertragen)
 * Braucht:   .NET 8 (Top-Level-Statements)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;

var stack = new ArrayStack();
stack.Push(3);
stack.Push(4);
stack.Push(5);
Check(stack.Peek() == 5 && stack.Peek(2) == 3, "Peek zählt von oben");

// UPN: "3 4 5 + *" -> 3 * (4 + 5)
stack.Push(stack.Pop() + stack.Pop());
stack.Push(stack.Pop() * stack.Pop());
Check(stack.Pop() == 27 && stack.Count == 0, "3 * (4 + 5) = 27");

try { stack.Pop(); Check(false, "Pop auf leerem Stack muss werfen"); }
catch (InvalidOperationException) { }
try { stack.Peek(0); Check(false, "Peek(0) auf leerem Stack muss werfen"); }
catch (ArgumentOutOfRangeException) { }
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public sealed class ArrayStack
{
    private double[] data = new double[1];

    public int Count { get; private set; }

    public void Push(double value)
    {
        if (Count == data.Length) Array.Resize(ref data, data.Length * 2);
        data[Count++] = value;
    }

    /// Am oberen Ende gibt es nichts zu verschieben: Zähler herunterzählen genügt, Pop ist O(1).
    public double Pop()
    {
        RequireNotEmpty();
        return data[--Count];
    }

    public double Peek()
    {
        RequireNotEmpty();
        return data[Count - 1];
    }

    /// 0 = oberstes Element, 1 = das darunter. Zwei Fehlerarten mit Absicht: "leer" ist ein falscher Zustand
    /// (InvalidOperationException), ein falscher Index ein falsches Argument (ArgumentOutOfRangeException).
    public double Peek(int indexFromTop)
    {
        if (indexFromTop < 0 || indexFromTop >= Count) throw new ArgumentOutOfRangeException(nameof(indexFromTop));
        return data[Count - 1 - indexFromTop];
    }

    public void Clear() => Count = 0;

    private void RequireNotEmpty()
    {
        if (Count == 0) throw new InvalidOperationException("Stack empty!");
    }
}
