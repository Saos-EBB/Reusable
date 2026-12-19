"""
HTML in lesbaren Text wandeln (Reihenfolge der Schritte zählt) (Python-Fassung)

Wozu:      Aus gescraptem HTML wird schlichter Text mit etwas Struktur (Überschriften als "## ",
           Listenpunkte als "- "), z. B. als Eingabe für Regex-Filter oder ein LLM.
           Nur Regex, kein Parser: reicht für Fließtext, ist aber KEIN Sicherheits-Sanitizer.
Ablauf:    1. HTML-Kommentare, dann <script>/<style> samt Inhalt entfernen (auch </script > und ein offenes <script>).
           2. Öffnende Struktur-Tags in Textmarker übersetzen (h1-h6, li, br/p/div/ul/ol).
           3. Alle übrigen Tags entfernen, auch am Stringende abgeschnittene ("</ul").
           4. Entities GENAU EINMAL dekodieren, und erst jetzt.
           5. Zeilen trimmen, drei und mehr Zeilenumbrüche auf zwei kürzen, Gesamttext trimmen.
Herkunft:  eigenes Projekt (privat): lib/normalize-description.ts (TypeScript-Original)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 html-zu-text-normalisieren.py
Geprüft:   ja, am 2026-11-15 mit python3 html-zu-text-normalisieren.py
"""
import re

_FLAGS = re.IGNORECASE
# \1 = derselbe Tagname wie beim Öffnen; [\s\S]*? nicht gierig, sonst verschwindet alles
# zwischen dem ersten <script> und dem letzten </script>.
# Endet bei </script> und </script > (Leerraum); ein nie geschlossenes <script> geht bis zum Ende (\Z).
SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>[\s\S]*?(?:</\1\s*>|\Z)", _FLAGS)
# Kommentare zuerst (samt Inhalt, auch ein offener bis zum Ende): ANY_TAG_RE verlangt nach "<" einen Buchstaben.
COMMENT_RE = re.compile(r"<!--[\s\S]*?(?:-->|\Z)")
# (?:\s[^<>]*)? erlaubt Attribute, ohne dass <li> auch <link> trifft.
HEADING_RE = re.compile(r"<h[1-6](?:\s[^<>]*)?\s*/?>", _FLAGS)
LIST_ITEM_RE = re.compile(r"<li(?:\s[^<>]*)?\s*/?>", _FLAGS)
BLOCK_BREAK_RE = re.compile(r"<(?:br|p|div|ul|ol)(?:\s[^<>]*)?\s*/?>", _FLAGS)
# ">" optional: ein abgeschnittenes "</ul" am Ende fällt mit weg. "3 < 5" bleibt unberührt.
ANY_TAG_RE = re.compile(r"</?[a-zA-Z][^<>]*>?")
ENTITY_RE = re.compile(r"&(#x?[0-9a-f]+|[a-z]+);", _FLAGS)

NAMED_ENTITIES = {
    "amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": " ",
    "ndash": "–", "mdash": "—", "hellip": "…",
}


def _decode_entity(match: re.Match[str]) -> str:
    code = match.group(1)
    if code.startswith("#"):
        is_hex = code[1:2].lower() == "x"
        num = int(code[2:], 16) if is_hex else int(code[1:])
        # chr() wirft oberhalb von U+10FFFF; ungültige Angaben bleiben einfach stehen.
        return chr(num) if 0 < num <= 0x10FFFF else match.group(0)
    return NAMED_ENTITIES.get(code.lower(), match.group(0))


def decode_entities_once(text: str) -> str:
    # EIN sub-Durchlauf: die Ausgabe wird nicht erneut durchsucht, "&amp;amp;" wird zu "&amp;".
    # html.unescape() aus der Standardbibliothek kennt alle Namen und arbeitet ebenfalls einstufig;
    # die eigene kleine Tabelle hier hält das Verhalten in allen Sprachfassungen gleich.
    return ENTITY_RE.sub(_decode_entity, text)


def html_to_text(html: str) -> str:
    text = SCRIPT_STYLE_RE.sub("", COMMENT_RE.sub("", html))

    # Nur öffnende Tags übersetzen; die schließenden fallen im nächsten Schritt weg.
    text = HEADING_RE.sub("\n\n## ", text)
    text = LIST_ITEM_RE.sub("\n- ", text)
    text = BLOCK_BREAK_RE.sub("\n", text)

    text = ANY_TAG_RE.sub("", text)

    # Erst NACH dem Tag-Entfernen dekodieren, sonst wird aus dem als Text gemeinten
    # "&lt;script&gt;" wieder Markup.
    text = decode_entities_once(text)

    # split("\n") statt splitlines(): splitlines trennt auch an \x0b, \x0c,   und verändert so den Text.
    text = "\n".join(line.strip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


if __name__ == "__main__":
    cases = [
        ('<h2>Titel</h2><ul><li>Erstens</li><li class="x">Zweitens</li></ul>', "## Titel\n\n- Erstens\n- Zweitens"),
        ("<div>Text<script>alert(1)</script><style>.x{color:red}</style><p>Mehr Text</p></div>", "Text\nMehr Text"),
        ("<ul><li>Punkt</li></ul", "- Punkt"),
        ("<p>a</p><!-- versteckt: geheim -->b", "ab"),
        ("a<!-- nie geschlossen <b>x</b>", "a"),
        ("<script>x()</script >Text<script>unclosed()", "Text"),
        ("Spring &amp; Kotlin", "Spring & Kotlin"),
        ("Spring &amp;amp; Kotlin", "Spring &amp; Kotlin"),
        ("Tippe &lt;b&gt; f&uuml;r fett", "Tippe <b> f&uuml;r fett"),
        ("&#8211; &#x2013; &#x110000;", "– – &#x110000;"),
        ("A\n\n\n\n\nB   \n3 < 5", "A\n\nB\n3 < 5"),
        ("", ""),
        ("Schon sauberer Text\n\nmit Absatz.", "Schon sauberer Text\n\nmit Absatz."),
    ]
    for source, expected in cases:
        actual = html_to_text(source)
        assert actual == expected, f"{source!r}: erwartet {expected!r}, bekommen {actual!r}"
    print("ok")
