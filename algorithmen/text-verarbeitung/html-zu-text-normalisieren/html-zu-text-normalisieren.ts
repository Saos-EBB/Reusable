/*
 * HTML in lesbaren Text wandeln (Reihenfolge der Schritte zählt)
 *
 * Wozu:      Aus gescraptem HTML (Stellenanzeige, Produkttext) wird schlichter Text mit etwas Struktur
 *            (Überschriften als "## ", Listenpunkte als "- "), z. B. als Eingabe für Regex-Filter oder ein LLM.
 *            Kein HTML-Parser, nur Regex: reicht für Fließtext, ist aber KEIN Sicherheits-Sanitizer.
 *            Das Ergebnis ist Text und muss beim Einsetzen in HTML wieder escapt werden: nach dem Dekodieren
 *            kann literal "<script>" darin stehen (nie als HTML/innerHTML ausgeben).
 * Ablauf:    1. HTML-Kommentare, dann <script>/<style> samt Inhalt entfernen (sonst bleibt der Code als Text stehen;
 *               </script > mit Leerraum und ein nie geschlossenes <script> werden mit erfasst).
 *            2. Öffnende Struktur-Tags in Textmarker übersetzen (h1-h6, li, br/p/div/ul/ol).
 *            3. Alle übrigen Tags entfernen, auch am Stringende abgeschnittene ("</ul").
 *            4. Entities GENAU EINMAL dekodieren, und erst jetzt.
 *            5. Zeilen trimmen, drei und mehr Zeilenumbrüche auf zwei kürzen, Gesamttext trimmen.
 * Herkunft:  eigenes Projekt (privat): lib/normalize-description.ts, Test test/normalize-description.test.ts
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node html-zu-text-normalisieren.ts
 * Geprüft:   ja, am 2026-11-15 mit node html-zu-text-normalisieren.ts und tsc --noEmit --strict
 */

// \1 verweist auf den geöffneten Tagnamen: <script> endet nur bei </script>, nicht bei </style>.
// [\s\S]*? statt .*? weil "." keine Zeilenumbrüche trifft; "?" (nicht gierig), sonst würde alles
// vom ersten <script> bis zum LETZTEN </script> der Seite verschwinden.
// Endet bei </script> UND </script > (Leerraum im End-Tag); ein nie geschlossenes <script> geht bis zum Textende
// (wie im Browser), statt als Code im Text zu bleiben. \b: <scripting> ist kein Skript.
const SCRIPT_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
// Kommentare zuerst (samt Inhalt, auch ein nie geschlossener bis zum Ende): sie blieben sonst als Text stehen, weil ANY_TAG_RE nach "<" einen Buchstaben verlangt.
const COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/g;
// (?:\s[^<>]*)? erlaubt Attribute, verhindert aber, dass <li> auch <link> oder <h1> auch <h1x> trifft.
const HEADING_RE = /<h[1-6](?:\s[^<>]*)?\s*\/?>/gi;
const LIST_ITEM_RE = /<li(?:\s[^<>]*)?\s*\/?>/gi;
const BLOCK_BREAK_RE = /<(?:br|p|div|ul|ol)(?:\s[^<>]*)?\s*\/?>/gi;
// Öffnend oder schließend. Das ">" ist optional (>?), damit ein abgeschnittenes "</ul" am Ende eines
// gekürzten Scrapes mit verschwindet. [a-zA-Z] direkt nach "<" lässt "3 < 5" in Ruhe.
const ANY_TAG_RE = /<\/?[a-zA-Z][^<>]*>?/g;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…',
};

// EIN replace-Durchlauf: replace sucht nicht in seiner eigenen Ausgabe weiter. Aus "&amp;amp;" wird
// deshalb "&amp;" (eine Stufe weniger), nicht "&". Zwei getrennte Aufrufe (erst &amp;, dann &lt;) würden
// doppelt dekodieren und aus "&amp;lt;" ein "<" machen, das der Autor als Text gemeint hatte.
function decodeEntitiesOnce(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match: string, code: string) => {
    if (code.startsWith('#')) {
      const isHex = code[1]?.toLowerCase() === 'x';
      const num = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      // String.fromCodePoint wirft RangeError oberhalb von U+10FFFF. Das Original prüfte nur
      // isFinite, ein "&#x110000;" im Scrape hätte den ganzen Lauf abgebrochen.
      return Number.isInteger(num) && num > 0 && num <= 0x10ffff ? String.fromCodePoint(num) : match;
    }
    // Unbekannte Namen unverändert lassen statt löschen: lieber "&foo;" im Text als verlorener Inhalt.
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

function htmlToText(html: string): string {
  let text = html.replace(COMMENT_RE, '').replace(SCRIPT_STYLE_RE, '');

  // Nur die ÖFFNENDEN Tags werden übersetzt; die schließenden fallen im nächsten Schritt weg.
  text = text.replace(HEADING_RE, '\n\n## ');
  text = text.replace(LIST_ITEM_RE, '\n- ');
  text = text.replace(BLOCK_BREAK_RE, '\n');

  text = text.replace(ANY_TAG_RE, '');

  // Entities erst NACH dem Tag-Entfernen. Andersherum würde aus dem als Text gemeinten
  // "&lt;script&gt;" ein echtes <script>, das der Schritt davor dann als Tag löscht oder,
  // schlimmer, das später jemand als Markup ausgibt.
  text = decodeEntitiesOnce(text);

  text = text.split('\n').map((line) => line.trim()).join('\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

// --- Demo ---
function expectEqual(actual: string, expected: string): void {
  if (actual !== expected) throw new Error(`erwartet ${JSON.stringify(expected)}, bekommen ${JSON.stringify(actual)}`);
}

expectEqual(htmlToText('<h2>Titel</h2><ul><li>Erstens</li><li class="x">Zweitens</li></ul>'), '## Titel\n\n- Erstens\n- Zweitens');
expectEqual(htmlToText('<div>Text<script>alert(1)</script><style>.x{color:red}</style><p>Mehr Text</p></div>'), 'Text\nMehr Text');
expectEqual(htmlToText('<ul><li>Punkt</li></ul'), '- Punkt'); // abgeschnittenes Tag am Ende
expectEqual(htmlToText('<p>a</p><!-- versteckt: geheim -->b'), 'ab'); // Kommentar samt Inhalt weg
expectEqual(htmlToText('a<!-- nie geschlossen <b>x</b>'), 'a'); // offener Kommentar bis zum Ende
expectEqual(htmlToText('<script>x()</script >Text<script>unclosed()'), 'Text'); // End-Tag mit Leerraum, offenes script
expectEqual(htmlToText('Spring &amp; Kotlin'), 'Spring & Kotlin');
expectEqual(htmlToText('Spring &amp;amp; Kotlin'), 'Spring &amp; Kotlin'); // nur eine Stufe
expectEqual(htmlToText('Tippe &lt;b&gt; f&uuml;r fett'), 'Tippe <b> f&uuml;r fett'); // Text bleibt Text, Unbekanntes bleibt stehen
expectEqual(htmlToText('&#8211; &#x2013; &#x110000;'), '– – &#x110000;'); // ungültiger Codepoint bleibt stehen
expectEqual(htmlToText('A\n\n\n\n\nB   \n3 < 5'), 'A\n\nB\n3 < 5');
expectEqual(htmlToText(''), '');
const plain = 'Schon sauberer Text\n\nmit Absatz.';
expectEqual(htmlToText(plain), plain); // idempotent auf sauberem Text
console.log('ok');
