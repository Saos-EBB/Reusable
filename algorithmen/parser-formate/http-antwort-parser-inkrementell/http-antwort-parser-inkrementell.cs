/*
 * HTTP/1.1-Antwort inkrementell erkennen: Content-Length, chunked, bis Verbindungsende
 *
 * Wozu:      Ein Client liest von einem Socket immer nur Stücke. Nach jedem Stück muss er wissen:
 *            Ist die Antwort schon vollständig, fehlt noch etwas, oder ist das kein HTTP?
 *            Dazu Statuscode und ob die Verbindung wiederverwendet werden darf (keep-alive).
 * Ablauf:    1. Header-Ende (Leerzeile) suchen; fehlt es, ist die Antwort unvollständig
 *               (oder kaputt, wenn der Puffer schon über dem Limit liegt).
 *            2. Statuszeile prüfen: "HTTP/x.y <dreistelliger Code>".
 *            3. Header zeilenweise lesen, Namen kleinschreiben, Content-Length,
 *               Transfer-Encoding und Connection merken.
 *            4. Body-Ende bestimmen: 1xx außer 101 sind Zwischenantworten (100 Continue) -> überspringen und
 *               die echte Antwort dahinter prüfen; 101/204/304 haben keinen Body -> fertig; chunked -> Chunks ablaufen;
 *               Content-Length -> Bytes zählen; sonst endet der Body erst mit dem Verbindungsende.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/worker.cpp (parse_response), dort C++
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp http-antwort-parser-inkrementell.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

public enum ParseState { Complete, Incomplete, Broken }

/// <summary>Status und KeepAlive sind nur gültig, sobald der Header vollständig ist.</summary>
public readonly record struct ParseResult(ParseState State, int Status = 0, bool KeepAlive = false);

public static class HttpResponseParser
{
    // Ohne Limit würde ein Server, der nie eine Leerzeile schickt, den Puffer endlos wachsen lassen.
    public const int MaxHeaderBytes = 16 * 1024;
    // Auch der Body braucht eine Obergrenze: Content-Length und Chunk-Größen kommen vom Server.
    public const long MaxBodyBytes = 64L * 1024 * 1024;

    private static readonly Regex StatusLine = new(@"^HTTP/(\d\.\d) (\d{3})( |$)");

    /// <param name="data">alles, was bisher von der Verbindung gelesen wurde</param>
    /// <param name="eof">der Server hat die Verbindung geschlossen</param>
    public static ParseResult Parse(ReadOnlySpan<byte> data, bool eof)
    {
        // Latin1 bildet jedes Byte auf genau ein Zeichen ab. So stimmen String-Positionen mit
        // Byte-Positionen überein; bei UTF-8 wären Content-Length und Chunk-Größen falsch gezählt.
        string input = Encoding.Latin1.GetString(data);

        // StringComparison.Ordinal: ohne die Angabe sucht IndexOf(string) kulturabhängig und langsam.
        int headEnd = input.IndexOf("\r\n\r\n", StringComparison.Ordinal);
        if (headEnd == -1)
            return new(input.Length > MaxHeaderBytes ? ParseState.Broken : ParseState.Incomplete);

        string[] lines = input[..headEnd].Split("\r\n");
        Match match = StatusLine.Match(lines[0]);
        if (!match.Success) return new(ParseState.Broken);
        int status = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
        // HTTP/1.0 schließt standardmäßig nach jeder Antwort, HTTP/1.1 hält offen.
        bool keepAlive = match.Groups[1].Value != "1.0";

        long? contentLength = null;
        bool chunked = false;
        foreach (string line in lines.Skip(1))
        {
            int colon = line.IndexOf(':');
            if (colon == -1) continue;
            // Header-Namen sind unabhängig von Groß-/Kleinschreibung. Invariant, damit das Ergebnis
            // nicht von der Systemsprache abhängt.
            string name = line[..colon].Trim().ToLowerInvariant();
            string value = line[(colon + 1)..].Trim().ToLowerInvariant();
            switch (name)
            {
                case "content-length":
                    // NumberStyles.None: nur Ziffern, kein Vorzeichen, keine Leerzeichen.
                    if (!long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out long length))
                        return new(ParseState.Broken);
                    // Zwei verschiedene Werte sind ein Angriff (Smuggling) oder ein Fehler: ablehnen.
                    if ((contentLength is long previous && previous != length) || length > MaxBodyBytes)
                        return new(ParseState.Broken);
                    contentLength = length;
                    break;
                case "transfer-encoding":
                    chunked = value.Contains("chunked");
                    break;
                case "connection":
                    if (value.Contains("close")) keepAlive = false;
                    else if (value.Contains("keep-alive")) keepAlive = true;
                    break;
            }
        }

        int body = headEnd + 4;
        // Diese Statuscodes haben nie einen Body, egal was Content-Length behauptet.
        // (Gilt auch für Antworten auf HEAD; das weiß aber nur der Aufrufer.)
        if (status is 101 or 204 or 304) return new(ParseState.Complete, status, keepAlive);
        // Andere 1xx (100 Continue, 103 Early Hints) sind nur Zwischenantworten: die echte Antwort folgt dahinter.
        if (status < 200) return Parse(data[body..], eof);

        if (chunked) // hat Vorrang vor Content-Length
        {
            // <Größe hex>[;Erweiterung]\r\n<Daten>\r\n ... 0\r\n[Trailer-Zeilen]\r\n
            long pos = body;
            long total = 0;
            while (true)
            {
                int eol = input.IndexOf("\r\n", (int)pos, StringComparison.Ordinal);
                if (eol == -1) return new(ParseState.Incomplete, status, keepAlive);
                string sizeText = input[(int)pos..eol].Split(';')[0].Trim();
                // NumberStyles.HexNumber allein ließe auch Leerzeichen zu, AllowHexSpecifier nicht.
                if (!int.TryParse(sizeText, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out int size) || size < 0)
                    return new(ParseState.Broken);
                total += size;
                if (size > MaxBodyBytes || total > MaxBodyBytes) return new(ParseState.Broken);
                if (size == 0)
                {
                    // Ab dem \r\n der 0-Zeile suchen, damit "0\r\n\r\n" (ohne Trailer) ebenfalls passt.
                    bool done = input.IndexOf("\r\n\r\n", eol, StringComparison.Ordinal) != -1;
                    return new(done ? ParseState.Complete : ParseState.Incomplete, status, keepAlive);
                }
                pos = eol + 2L + size + 2; // Daten + abschließendes \r\n
                if (input.Length < pos) return new(ParseState.Incomplete, status, keepAlive);
            }
        }

        if (contentLength is long expected)
            return new(input.Length - body >= expected ? ParseState.Complete : ParseState.Incomplete, status, keepAlive);

        // Weder Länge noch chunked: der Body reicht bis zum Verbindungsende. Die Verbindung ist
        // danach zwangsläufig zu, also nie keep-alive, auch wenn der Header etwas anderes sagt.
        return new(eof ? ParseState.Complete : ParseState.Incomplete, status, false);
    }
}

public static class Program
{
    private static ParseResult Parse(string text, bool eof = false) =>
        HttpResponseParser.Parse(Encoding.Latin1.GetBytes(text), eof);

    // Eigene Prüf-Funktion: Debug.Assert wird im Release-Build entfernt.
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        const string ok = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello";

        // So wird es benutzt: nach jedem gelesenen Stück erneut den ganzen Puffer prüfen.
        int calls = 0;
        for (int end = 7; ; end += 7)
        {
            calls++;
            if (Parse(ok[..Math.Min(end, ok.Length)]).State == ParseState.Complete) break;
        }
        Check(calls == 7, "erst mit dem letzten Stück fertig");

        Check(Parse(ok) == new ParseResult(ParseState.Complete, 200, true), "200 keep-alive");
        Check(Parse("HTTP/1.1 200 OK\r\nContent-Le").State == ParseState.Incomplete, "Header noch offen");

        const string chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\nA;x=1\r\n0123456789\r\n0\r\n\r\n";
        Check(Parse(chunked).State == ParseState.Complete, "chunked fertig");
        Check(Parse(chunked[..^2]).State == ParseState.Incomplete, "chunked ohne Schluss");
        Check(Parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n").State == ParseState.Broken, "kein Hex");

        Check(Parse("HTTP/1.1 204 No Content\r\n\r\n").State == ParseState.Complete, "204 ohne Body");
        Check(Parse("HTTP/1.1 304 Not Modified\r\nContent-Length: 99\r\n\r\n").State == ParseState.Complete, "304 ohne Body");

        // Ohne Längenangabe entscheidet erst das Verbindungsende.
        const string untilEof = "HTTP/1.0 200 OK\r\n\r\nabc";
        Check(Parse(untilEof).State == ParseState.Incomplete, "wartet auf EOF");
        Check(Parse(untilEof, eof: true) == new ParseResult(ParseState.Complete, 200, false), "EOF beendet");

        Check(!Parse("HTTP/1.1 200 OK\r\nCONNECTION:  Close \r\nContent-Length: 0\r\n\r\n").KeepAlive, "close");
        Check(Parse("HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n").KeepAlive, "1.0 keep-alive");

        // 1xx ist nur eine Zwischenantwort: erst die Antwort dahinter entscheidet.
        Check(Parse("HTTP/1.1 100 Continue\r\n\r\n").State == ParseState.Incomplete, "100 allein ist nicht fertig");
        Check(Parse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi") == new ParseResult(ParseState.Complete, 200, true), "100, dann 200");
        Check(Parse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nh").State == ParseState.Incomplete, "100, dann 200 unvollständig");
        Check(Parse("HTTP/1.1 101 Switching Protocols\r\n\r\n").State == ParseState.Complete, "101 endet HTTP");
        // Body-Grenzen und widersprüchliche Content-Length.
        Check(Parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffff\r\n").State == ParseState.Broken, "Chunk über dem Limit");
        Check(Parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4000001\r\n").State == ParseState.Broken, "Chunk über 64 MiB");
        Check(Parse("HTTP/1.1 200 OK\r\nContent-Length: 99999999999\r\n\r\n").State == ParseState.Broken, "Content-Length über dem Limit");
        Check(Parse("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 50\r\n\r\n").State == ParseState.Broken, "widersprüchliche Content-Length");
        Check(Parse("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\nhi").State == ParseState.Complete, "gleiche Content-Length doppelt");

        Check(Parse("SMTP ready\r\n\r\n").State == ParseState.Broken, "kein HTTP");
        Check(Parse("HTTP/1.1 200 OK\r\nContent-Length: 5x\r\n\r\n").State == ParseState.Broken, "Länge keine Zahl");
        Check(Parse("HTTP/1.1 200 OK\r\n" + new string('x', HttpResponseParser.MaxHeaderBytes)).State == ParseState.Broken, "Header zu groß");

        Console.WriteLine("ok");
    }
}
