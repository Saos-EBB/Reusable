/*
 * Dynamisches Array mit Verdopplung (eigene List<double>)
 * Wozu:      Zeigt, was List<T> intern tut: ein Array fester Länge, das bei Bedarf durch ein doppelt so großes
 *            ersetzt wird. Im Alltag nimmt man List<T>.
 * Ablauf:    1. Kapazität (data.Length) und Größe (Count) getrennt führen.
 *            2. Add: ist das Array voll, neues mit doppelter Länge anlegen und umkopieren.
 *            3. Insert: Elemente dahinter von hinten nach vorn nach rechts schieben.
 *            4. RemoveAt: Elemente dahinter von vorn nach hinten nach links schieben.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyList.java (Java, hier nach C# übertragen)
 * Braucht:   .NET 8 (Top-Level-Statements)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;

// ---- Demo (Top-Level-Statements müssen vor den Typdeklarationen stehen) ----
var list = new DynamicArray();
for (int i = 1; i <= 5; i++) list.Add(i * 10);
Check(list.Count == 5 && list.Capacity == 8, "1 -> 2 -> 4 -> 8");

list.Insert(0, 5);
list.Insert(list.Count, 60);
Check(list.ToString() == "[5, 10, 20, 30, 40, 50, 60]", list.ToString());

Check(list.RemoveAt(1) == 10, "RemoveAt liefert das entfernte Element");
Check(list[1] == 20, "Nachfolger ist aufgerückt");

try { _ = list[list.Count]; Check(false, "list[Count] muss werfen"); }
catch (ArgumentOutOfRangeException) { }

list.Clear();
Check(list.Count == 0 && list.Capacity == 8, "Clear behält den Speicher");
Console.WriteLine("ok");

// Debug.Assert ist im Release-Build wirkungslos, deshalb ein eigenes Check.
static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public sealed class DynamicArray
{
    // Startkapazität 1 zeigt die Verdopplung früh.
    private double[] data = new double[1];

    public int Count { get; private set; }
    public int Capacity => data.Length;   // nur für die Demo

    /// Amortisiert O(1): Umkopiert wird nur bei 1, 2, 4, 8 ... Elementen, zusammen höchstens 2n Kopien.
    public void Add(double value)
    {
        if (Count == data.Length) Grow();
        data[Count++] = value;
    }

    /// pos == Count ist erlaubt (anhängen), darum "pos > Count".
    public void Insert(int pos, double value)
    {
        if (pos < 0 || pos > Count) throw new ArgumentOutOfRangeException(nameof(pos));
        if (Count == data.Length) Grow();
        // Von hinten nach vorn; vorwärts würde der Wert an pos alle folgenden überschreiben.
        for (int i = Count; i > pos; i--) data[i] = data[i - 1];
        data[pos] = value;
        Count++;
    }

    /// Lesen: idx == Count ist NICHT erlaubt, dort liegt nur alter Speicher.
    public double this[int idx]
    {
        get { CheckIndex(idx); return data[idx]; }
    }

    public double RemoveAt(int idx)
    {
        CheckIndex(idx);
        double removed = data[idx];
        for (int i = idx; i < Count - 1; i++) data[i] = data[i + 1];
        Count--;
        return removed;
    }

    /// Bei double reicht das. Bei Referenztypen: Array.Clear(data, 0, Count), sonst hält das Array die Objekte fest.
    public void Clear() => Count = 0;

    public override string ToString() => "[" + string.Join(", ", data.AsSpan(0, Count).ToArray()) + "]";

    private void CheckIndex(int idx)
    {
        if (idx < 0 || idx >= Count) throw new ArgumentOutOfRangeException(nameof(idx));
    }

    private void Grow()
    {
        var bigger = new double[data.Length * 2];
        Array.Copy(data, bigger, Count);
        data = bigger;
    }
}
