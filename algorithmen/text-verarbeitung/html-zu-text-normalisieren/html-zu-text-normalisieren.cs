/*
 * HTML in lesbaren Text wandeln (Reihenfolge der Schritte zählt) (C#-Fassung)
 *
 * Wozu:      Aus gescraptem HTML wird schlichter Text mit etwas Struktur (Überschriften als "## ",
 *            Listenpunkte als "- "). Nur Regex, kein Parser: reicht für Fließtext, ist aber KEIN
 *            Sicherheits-Sanitizer.
 * Ablauf:    1. HTML-Kommentare, dann <script>/<style> samt Inhalt entfernen (auch </script > und ein offenes <script>).
 *            2. Öffnende Struktur-Tags in Textmarker übersetzen (h1-h6, li, br/p/div/ul/ol).
 *            3. Alle übrigen Tags entfernen, auch am Stringende abgeschnittene ("</ul").
 *            4. Entities GENAU EINMAL dekodieren, und erst jetzt.
 *            5. Zeilen trimmen, drei und mehr Zeilenumbrüche auf zwei kürzen, Gesamttext trimmen.
 * Herkunft:  eigenes Projekt (privat): lib/normalize-description.ts (TypeScript-Original)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

public static class HtmlToText
{
    // Compiled lohnt sich, weil die Muster statisch sind und oft laufen. Bei fremder Eingabe zusätzlich
    // ein Zeitlimit setzen (Regex-Konstruktor mit matchTimeout), .NET-Regex kann sonst sehr lange rechnen.
    private const RegexOptions Opt = RegexOptions.IgnoreCase | RegexOptions.Compiled | RegexOptions.CultureInvariant;
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(2);

    // \1 = derselbe Tagname wie beim Öffnen; [\s\S]*? nicht gierig, sonst verschwindet alles
    // zwischen dem ersten <script> und dem letzten </script>.
    private static readonly Regex ScriptStyle = new(@"<(script|style)\b[^>]*>[\s\S]*?(?:</\1\s*>|\z)", Opt, Timeout);
    // Kommentare zuerst (samt Inhalt, auch ein offener bis zum Ende): ANY_TAG verlangt nach "<" einen Buchstaben.
    private static readonly Regex Comment = new(@"<!--[\s\S]*?(?:-->|\z)", Opt, Timeout);
    // (?:\s[^<>]*)? erlaubt Attribute, ohne dass <li> auch <link> trifft.
    private static readonly Regex Heading = new(@"<h[1-6](?:\s[^<>]*)?\s*/?>", Opt, Timeout);
    private static readonly Regex ListItem = new(@"<li(?:\s[^<>]*)?\s*/?>", Opt, Timeout);
    private static readonly Regex BlockBreak = new(@"<(?:br|p|div|ul|ol)(?:\s[^<>]*)?\s*/?>", Opt, Timeout);
    // ">" optional: ein abgeschnittenes "</ul" am Ende fällt mit weg. "3 < 5" bleibt unberührt.
    private static readonly Regex AnyTag = new(@"</?[a-zA-Z][^<>]*>?", Opt, Timeout);
    private static readonly Regex Entity = new(@"&(#x?[0-9a-f]+|[a-z]+);", Opt, Timeout);
    private static readonly Regex ManyNewlines = new(@"\n{3,}", RegexOptions.Compiled, Timeout);

    private static readonly Dictionary<string, string> NamedEntities = new(StringComparer.OrdinalIgnoreCase)
    {
        ["amp"] = "&", ["lt"] = "<", ["gt"] = ">", ["quot"] = "\"", ["apos"] = "'", ["nbsp"] = " ",
        ["ndash"] = "–", ["mdash"] = "—", ["hellip"] = "…",
    };

    // EIN Replace-Durchlauf mit MatchEvaluator: die Ausgabe wird nicht erneut durchsucht,
    // "&amp;amp;" wird zu "&amp;". (WebUtility.HtmlDecode kennt alle Namen und ist ebenfalls einstufig;
    // die eigene Tabelle hält das Verhalten in allen Sprachfassungen gleich.)
    public static string DecodeEntitiesOnce(string text) => Entity.Replace(text, match =>
    {
        var code = match.Groups[1].Value;
        if (code[0] == '#')
        {
            var hex = code.Length > 1 && (code[1] == 'x' || code[1] == 'X');
            var digits = code.Substring(hex ? 2 : 1);
            var ok = int.TryParse(digits, hex ? NumberStyles.AllowHexSpecifier : NumberStyles.None,
                CultureInfo.InvariantCulture, out var num);
            // ConvertFromUtf32 wirft bei Surrogaten und oberhalb von U+10FFFF; solche Angaben bleiben stehen.
            var valid = ok && num > 0 && num <= 0x10FFFF && (num < 0xD800 || num > 0xDFFF);
            return valid ? char.ConvertFromUtf32(num) : match.Value;
        }
        return NamedEntities.TryGetValue(code, out var replacement) ? replacement : match.Value;
    });

    public static string Convert(string html)
    {
        var text = ScriptStyle.Replace(Comment.Replace(html, ""), "");

        // Nur öffnende Tags übersetzen; die schließenden fallen im nächsten Schritt weg.
        // Im Ersatztext hat "$" Sonderbedeutung (hier kommt keins vor).
        text = Heading.Replace(text, "\n\n## ");
        text = ListItem.Replace(text, "\n- ");
        text = BlockBreak.Replace(text, "\n");

        text = AnyTag.Replace(text, "");

        // Erst NACH dem Tag-Entfernen dekodieren, sonst wird aus dem als Text gemeinten
        // "&lt;script&gt;" wieder Markup.
        text = DecodeEntitiesOnce(text);

        text = string.Join("\n", text.Split('\n').Select(line => line.Trim()));
        text = ManyNewlines.Replace(text, "\n\n");
        return text.Trim();
    }
}

public static class Program
{
    public static void Main()
    {
        Expect("<h2>Titel</h2><ul><li>Erstens</li><li class=\"x\">Zweitens</li></ul>", "## Titel\n\n- Erstens\n- Zweitens");
        Expect("<div>Text<script>alert(1)</script><style>.x{color:red}</style><p>Mehr Text</p></div>", "Text\nMehr Text");
        Expect("<ul><li>Punkt</li></ul", "- Punkt");
        Expect("<p>a</p><!-- versteckt: geheim -->b", "ab");
        Expect("a<!-- nie geschlossen <b>x</b>", "a");
        Expect("<script>x()</script >Text<script>unclosed()", "Text");
        Expect("Spring &amp; Kotlin", "Spring & Kotlin");
        Expect("Spring &amp;amp; Kotlin", "Spring &amp; Kotlin");
        Expect("Tippe &lt;b&gt; f&uuml;r fett", "Tippe <b> f&uuml;r fett");
        Expect("&#8211; &#x2013; &#x110000;", "– – &#x110000;");
        Expect("A\n\n\n\n\nB   \n3 < 5", "A\n\nB\n3 < 5");
        Expect("", "");
        Console.WriteLine("ok");
    }

    private static void Expect(string html, string expected)
    {
        var actual = HtmlToText.Convert(html);
        if (actual != expected) throw new Exception($"erwartet [{expected}], bekommen [{actual}]");
    }
}
