/*
 * Ausnahmen und Kommazahlen testen (C#, xUnit)
 *
 * Wozu:      Prüfen, dass ein Aufruf die richtige Ausnahme wirft, und Kommazahlen mit Toleranz
 *            vergleichen. Entspricht `assertThrows` und `assertEquals(a, b, delta)` aus JUnit.
 * Ablauf:    1. `Assert.Throws<T>(() => aufruf())`: Aufruf als Lambda. Gibt die Ausnahme zurück.
 *            2. Nachricht und Eigenschaften (z. B. `ParamName`) an der zurückgegebenen Ausnahme prüfen.
 *            3. Async: `await Assert.ThrowsAsync<T>(() => aufrufAsync())`.
 *            4. Kommazahlen: `Assert.Equal(erwartet, wert, tolerance: 0.01)` oder
 *               `Assert.InRange(wert, von, bis)`.
 * Herkunft:  java-learning: ausbildung-uebungen/src/test/java/PM/PersonTest.java, PM/PMExTest.java,
 *            Shapes/TestWorking.java, Shapes/TestFailure.java (dort Java/JUnit 5; hier übertragen)
 * Braucht:   .NET 8 und xUnit 2.5 oder neuer (Projekt mit `dotnet new xunit` anlegen, Datei hineinlegen)
 * Starten:   dotnet test
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 *
 * Fallstricke:
 * - `Assert.Throws<T>` verlangt GENAU den Typ T. Eine abgeleitete Ausnahme lässt den Test scheitern
 *   (anders als JUnit). Für "T oder Unterklasse": `Assert.ThrowsAny<T>`.
 * - `Assert.ThrowsAsync` ohne `await` prüft nichts: der Test ist fertig, bevor die Aufgabe läuft.
 *   Die Testmethode muss dafür `async Task` zurückgeben, nicht `async void`.
 * - `Assert.Equal(double, double, int precision)` RUNDET beide Werte auf so viele Nachkommastellen und
 *   vergleicht dann. Das ist nicht dasselbe wie eine Toleranz: 0.0149 und 0.0151 liegen dicht beieinander,
 *   runden bei precision 2 aber auf 0.01 und 0.02. Die Fassung mit `tolerance:` vermeidet das.
 * - Erwartungswerte unabhängig ausrechnen. Im Original stand als erwartete Kreisfläche für Radius 3 der
 *   Wert 18,85. Das ist der Umfang; die Formeln im Code waren vertauscht und der Test schrieb das fest.
 */
using System;
using System.Threading.Tasks;
using Xunit;

// ── Code unter Test ─────────────────────────────────────────────────────────

public sealed class Circle
{
    public double Radius { get; }

    public Circle(double radius)
    {
        if (!(radius >= 0)) // so geschrieben fängt es auch NaN
        {
            throw new ArgumentOutOfRangeException(nameof(radius), radius, "Radius darf nicht negativ sein.");
        }
        Radius = radius;
    }

    public double Area() => Math.PI * Radius * Radius;

    public double Perimeter() => 2 * Math.PI * Radius;

    public static async Task<Circle> LoadAsync(Func<Task<string>> source)
    {
        var text = await source();
        return new Circle(double.Parse(text, System.Globalization.CultureInfo.InvariantCulture));
    }
}

// ── Tests ───────────────────────────────────────────────────────────────────

public class ExceptionTests
{
    [Fact]
    public void Constructor_rejects_negative_radius()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => new Circle(-3));
    }

    [Fact]
    public void Exception_names_parameter_and_value()
    {
        var ex = Assert.Throws<ArgumentOutOfRangeException>(() => new Circle(-3));
        Assert.Equal("radius", ex.ParamName);
        Assert.Equal(-3.0, ex.ActualValue);
        Assert.Contains("nicht negativ", ex.Message);
    }

    [Fact]
    public void Base_class_needs_ThrowsAny()
    {
        // ArgumentOutOfRangeException ist eine ArgumentException. Assert.Throws<ArgumentException> wäre hier rot.
        Assert.ThrowsAny<ArgumentException>(() => new Circle(-1));
    }

    [Fact]
    public async Task Async_failure_needs_await()
    {
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => Circle.LoadAsync(() => Task.FromResult("-1")));
        await Assert.ThrowsAsync<FormatException>(() => Circle.LoadAsync(() => Task.FromResult("drei")));
    }

    [Fact]
    public void Valid_input_does_not_throw()
    {
        // Kein eigenes Assert nötig: eine unerwartete Ausnahme lässt den Test scheitern.
        // Wer es ausdrücklich will: Record.Exception liefert null, wenn nichts geworfen wurde.
        Assert.Null(Record.Exception(() => new Circle(0)));
    }
}

public class FloatTests
{
    [Fact]
    public void Doubles_are_not_exact()
    {
        Assert.NotEqual(0.3, 0.1 + 0.2); // 0.30000000000000004
        Assert.Equal(0.3, 0.1 + 0.2, tolerance: 1e-9);
    }

    [Fact]
    public void Area_and_perimeter_calculated_by_hand()
    {
        var circle = new Circle(3);
        Assert.Equal(28.27, circle.Area(), tolerance: 0.01);      // π · 3² = 28,274...
        Assert.Equal(18.85, circle.Perimeter(), tolerance: 0.01); // 2 · π · 3 = 18,849...
    }

    [Theory] // dieselbe Prüfung für mehrere Wertepaare
    [InlineData(0, 0)]
    [InlineData(1, 3.14159)]
    [InlineData(10, 314.159)]
    public void Area_for_several_radii(double radius, double expected)
    {
        Assert.Equal(expected, new Circle(radius).Area(), tolerance: 0.001);
    }

    [Fact]
    public void Range_check_as_alternative()
    {
        Assert.InRange(new Circle(3).Area(), 28.26, 28.28);
    }
}
