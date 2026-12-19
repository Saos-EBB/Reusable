#!/usr/bin/env python3
"""
Webfonts selbst hosten, Variante fonttools: auf die benötigten Zeichen zuschneiden, Lizenz mitführen

Wozu:      Eine Zierschrift, von der die Seite nur drei Buchstaben zeigt (Logo „Sao“), wiegt als volle
           Datei schnell mehrere hundert KB. Zugeschnitten auf genau diese Zeichen bleiben 1-3 KB, klein
           genug, um viele davon vorab zu laden. Die Dateien liegen danach im eigenen Projekt; zur
           Laufzeit geht keine Anfrage an einen Schrift-Dienst (Datenschutz, kein fremder Ausfall).
Ablauf:    1. Alle .ttf/.otf im Quellordner durchgehen und die Zeichentabelle (cmap) lesen.
           2. Bericht: Welcher Schrift fehlen benötigte Zeichen? Dort fiele der Browser still auf die
              Ersatzschrift zurück, ohne Fehlermeldung.
           3. Zuschneiden nach WOFF2; Copyright- und Lizenzfelder bleiben ausdrücklich erhalten.
           4. Schriften mit „Reserved Font Name“ bekommen im Subset einen neuen Familiennamen.
           5. Passende @font-face-Regeln mit unicode-range ausgeben.
Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: scripts/subset-fonts.py, scripts/fetch-webfonts.py, app/fonts.css,
           app/globals.css, lib/brand/fonts.ts
Braucht:   Python 3.10+, fonttools und brotli (pip install fonttools brotli); geprüft mit fonttools 4.68
Starten:   python3 webfonts-selbst-hosten.fonttools.py fonts-quelle/ public/fonts/ --text "Sao"
           python3 webfonts-selbst-hosten.fonttools.py fonts-quelle/ public/fonts/ --report   (nur prüfen)
           python3 webfonts-selbst-hosten.fonttools.py --demo   (baut eine Testschrift und prüft sich selbst)
Geprüft:   ja, am 2026-11-16 mit python3 webfonts-selbst-hosten.fonttools.py --demo (Python 3.13, fonttools
           in einem venv) und zusätzlich an einer echten Systemschrift (.ttf, 3 Zeichen)

Nicht enthalten: das einmalige Herunterladen der Schriften. Man holt die Dateien einmal von Hand beim
Anbieter (samt Lizenztext) und legt sie in den Quellordner; das Skript arbeitet nur auf lokalen Dateien.
"""

from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

# name-Tabelle: IDs, die das Subset behalten muss. pyftsubset wirft sonst fast alle weg, darunter
# Copyright (0), Lizenztext (13) und Lizenz-URL (14). Die SIL Open Font License verlangt aber, dass die
# Lizenz mit jeder Kopie der Schrift mitreist, auch mit einer zugeschnittenen.
KEEP_NAME_IDS = "0,1,2,3,4,5,6,7,8,9,11,12,13,14"

# Schriften unter OFL „mit Reserved Font Name“: Eine veränderte Fassung darf den geschützten Namen nicht
# tragen, und ein Subset IST eine veränderte Fassung. Schlüssel = Dateiname ohne Endung, Wert = neuer Name.
# Wer hier umbenennt, muss denselben Namen im CSS (font-family) und überall im Code verwenden, sonst greift
# die Regel ins Leere und der Browser nimmt wieder still die Ersatzschrift.
RENAME_RESERVED: dict[str, str] = {
    # "OriginalDatei": "Neuer Name",
}


def codepoints_of(font_path: Path) -> set[int]:
    """Alle Zeichen, die die Schrift überhaupt kennt."""
    from fontTools.ttLib import TTFont

    # lazy=True: nur die Tabellen lesen, die gebraucht werden. Spart bei großen Schriften viel Zeit.
    with TTFont(str(font_path), fontNumber=0, lazy=True) as font:
        found: set[int] = set()
        for table in font["cmap"].tables:
            found.update(table.cmap.keys())
        return found


def rename_family(font_path: Path, new_name: str) -> None:
    """Familiennamen in der name-Tabelle ersetzen (1 Familie, 4 voller Name, 6 PostScript, 16 typografische
    Familie, 3 eindeutige Kennung). Alle Einträge, weil Programme je nach Plattform andere lesen."""
    from fontTools.ttLib import TTFont

    compact = new_name.replace(" ", "")
    font = TTFont(str(font_path))
    for record in font["name"].names:
        if record.nameID in (1, 4, 16):
            record.string = new_name
        elif record.nameID == 6:
            record.string = compact  # PostScript-Name darf keine Leerzeichen haben
        elif record.nameID == 3:
            record.string = f"{compact}-subset"
    font.flavor = "woff2"  # sonst schreibt save() wieder rohes TTF
    font.save(str(font_path))
    font.close()


def unicode_range(text: str) -> str:
    """'Sao' -> 'U+53, U+61, U+6F'. Aufeinanderfolgende Zeichen werden zu Bereichen (U+41-5A)."""
    points = sorted({ord(char) for char in text})
    ranges: list[tuple[int, int]] = []
    for point in points:
        if ranges and point == ranges[-1][1] + 1:
            ranges[-1] = (ranges[-1][0], point)
        else:
            ranges.append((point, point))
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in ranges)


def font_face(family: str, url: str, text: str, display: str) -> str:
    """unicode-range sagt dem Browser, für welche Zeichen die Datei zuständig ist. Kommt keins davon auf
    der Seite vor, lädt er sie gar nicht; und andere Zeichen sucht er gleich in der nächsten Schrift der
    font-family-Kette statt in dieser Datei."""
    return (
        "@font-face {\n"
        f'  font-family: "{family}";\n'
        f'  src: url("{url}") format("woff2");\n'
        f"  font-display: {display};\n"
        f"  unicode-range: {unicode_range(text)};\n"
        "}"
    )


def family_name(font_path: Path) -> str:
    from fontTools.ttLib import TTFont

    with TTFont(str(font_path), lazy=True) as font:
        # getBestFamilyName kennt die Rangfolge der name-IDs (16 vor 1) und die Plattformen
        return font["name"].getBestFamilyName() or font_path.stem


def run(source: Path, target: Path, text: str, report_only: bool, display: str, url_prefix: str) -> dict:
    """Schneidet alle Schriften zu. Gibt zurück, was passiert ist, damit Aufrufer und Demo es prüfen können."""
    from fontTools import subset

    wanted = "".join(sorted(set(text) - {" "}))  # Leerzeichen braucht keine eigene Glyphe im Subset
    files = sorted(p for p in source.iterdir() if p.suffix.lower() in (".ttf", ".otf"))
    result = {"written": [], "incomplete": [], "failed": [], "renamed": [], "css": [], "before": 0, "after": 0}
    if not report_only:
        target.mkdir(parents=True, exist_ok=True)

    for path in files:
        try:
            known = codepoints_of(path)
        except Exception as exc:  # defekte Datei: melden und weitermachen, nicht den ganzen Lauf abbrechen
            result["failed"].append((path.name, f"nicht lesbar: {exc}"))
            continue

        missing = [char for char in wanted if ord(char) not in known]
        if missing:
            result["incomplete"].append((path.name, "".join(missing)))
            continue  # eine Schrift, der Zeichen fehlen, gar nicht erst ausliefern
        if report_only:
            continue

        out = target / f"{path.stem}.woff2"
        try:
            subset.main([
                str(path),
                f"--text={wanted}",
                "--flavor=woff2",              # braucht das Paket brotli
                "--layout-features=",          # keine Ligaturen/Alternativen: bei drei Zeichen nur Ballast.
                                               # Für Fließtext diese Zeile weglassen (Kerning, Ligaturen).
                "--no-hinting",                # Hinting hilft nur kleinen Graden unter altem Windows
                "--desubroutinize",            # CFF-Schriften (.otf) werden nach dem Zuschnitt so kleiner
                f"--name-IDs={KEEP_NAME_IDS}",
                "--name-legacy",               # auch die alten Mac-Namenseinträge behalten
                f"--output-file={out}",
            ])
        except Exception as exc:
            result["failed"].append((path.name, str(exc)))
            continue

        if path.stem in RENAME_RESERVED:
            rename_family(out, RENAME_RESERVED[path.stem])
            result["renamed"].append((path.stem, RENAME_RESERVED[path.stem]))

        result["before"] += path.stat().st_size
        result["after"] += out.stat().st_size
        result["written"].append(out)
        result["css"].append(font_face(family_name(out), f"{url_prefix}/{out.name}", wanted, display))

    return result


def print_report(result: dict, report_only: bool) -> None:
    if result["incomplete"]:
        print(f"\nSchriften ohne die benötigten Zeichen ({len(result['incomplete'])}), nicht ausgeliefert:")
        for name, missing in result["incomplete"]:
            print(f"  {name:<32} fehlt: {missing}")
    if result["failed"]:
        print(f"\nFehlgeschlagen ({len(result['failed'])}):")
        for name, reason in result["failed"]:
            print(f"  {name}: {reason}")
    if result["renamed"]:
        print("\nWegen Reserved Font Name umbenannt (CSS und Code müssen denselben Namen benutzen):")
        for stem, new_name in result["renamed"]:
            print(f"  {stem} -> {new_name}")
    if report_only:
        print("\nNur Bericht, nichts geschrieben.")
        return
    print(f"\n{len(result['written'])} Schriften geschrieben: "
          f"{result['before'] / 1024:.1f} KB vorher, {result['after'] / 1024:.1f} KB nachher")
    print("\n/* @font-face-Regeln (ins Stylesheet übernehmen) */\n")
    print("\n\n".join(result["css"]))


# ---------- Demo: baut eine winzige Schrift, schneidet sie zu und prüft das Ergebnis ----------

def build_test_font(path: Path, family: str, chars: str) -> None:
    """Kleinste gültige TrueType-Schrift: jedes Zeichen ein Rechteck. Reicht, um Zuschnitt, Namensfelder
    und Umbenennung zu prüfen, ohne eine fremde Schriftdatei ins Repo zu legen."""
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen

    def box():
        pen = TTGlyphPen(None)
        pen.moveTo((100, 0)); pen.lineTo((100, 700)); pen.lineTo((500, 700)); pen.lineTo((500, 0))
        pen.closePath()
        return pen.glyph()

    names = [f"uni{ord(c):04X}" for c in chars]
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder([".notdef", *names])
    builder.setupCharacterMap({ord(c): n for c, n in zip(chars, names)})
    builder.setupGlyf({".notdef": box(), **{n: box() for n in names}})
    builder.setupHorizontalMetrics({n: (600, 100) for n in [".notdef", *names]})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupNameTable({
        "copyright": "Copyright 2026 Example Foundry",
        "familyName": family,
        "styleName": "Regular",
        "psName": family.replace(" ", "") + "-Regular",
        "licenseDescription": "Licensed under the SIL Open Font License, Version 1.1.",
        "licenseInfoURL": "https://example.com/OFL",
    })
    builder.setupOS2()
    builder.setupPost()
    builder.save(str(path))


def demo() -> None:
    from fontTools.ttLib import TTFont

    with tempfile.TemporaryDirectory() as tmp:
        source, target = Path(tmp) / "src", Path(tmp) / "out"
        source.mkdir()
        build_test_font(source / "Complete.ttf", "Reserved Display", "SaoXYZ0123")
        build_test_font(source / "NoLowercase.ttf", "Caps Only", "SAO")
        RENAME_RESERVED["Complete"] = "Display Cut"

        result = run(source, target, "Sao", report_only=False, display="block", url_prefix="/fonts")
        print_report(result, report_only=False)

        out = target / "Complete.woff2"
        assert [p.name for p in result["written"]] == ["Complete.woff2"]
        assert result["incomplete"] == [("NoLowercase.ttf", "ao")], result["incomplete"]
        assert not (target / "NoLowercase.woff2").exists()

        with TTFont(str(out)) as font:
            assert font.flavor == "woff2"
            assert set(font.getBestCmap()) == {ord("S"), ord("a"), ord("o")}, "nur die drei Zeichen bleiben"
            name = font["name"]
            assert "Example Foundry" in name.getDebugName(0), "Copyright erhalten"
            assert "Open Font License" in name.getDebugName(13), "Lizenztext erhalten"
            assert name.getDebugName(14) == "https://example.com/OFL", "Lizenz-URL erhalten"
            assert name.getBestFamilyName() == "Display Cut", "geschützter Name ersetzt"
            assert name.getDebugName(6) == "DisplayCut"

        css = result["css"][0]
        assert 'font-family: "Display Cut"' in css and "unicode-range: U+53, U+61, U+6F;" in css
        assert unicode_range("ABCx") == "U+41-43, U+78"
        assert out.stat().st_size < (source / "Complete.ttf").stat().st_size
        print("\nDemo: alle Prüfungen bestanden")


def main() -> int:
    parser = argparse.ArgumentParser(description="Schriften auf benötigte Zeichen zuschneiden (WOFF2)")
    parser.add_argument("source", nargs="?", type=Path, help="Ordner mit .ttf/.otf")
    parser.add_argument("target", nargs="?", type=Path, help="Zielordner für .woff2")
    parser.add_argument("--text", default="Sao", help="Zeichen, die erhalten bleiben")
    parser.add_argument("--report", action="store_true", help="nur prüfen, nichts schreiben")
    # swap = Text sofort in der Ersatzschrift, später tauschen (Lesetext).
    # block = kurz unsichtbar (Logo, Zierschrift: der Sprung sähe schlimmer aus als die Lücke).
    parser.add_argument("--display", default="block", choices=["swap", "block", "fallback", "optional"])
    parser.add_argument("--url-prefix", default="/fonts", help="Pfad der Dateien aus Sicht des Stylesheets")
    parser.add_argument("--demo", action="store_true", help="Selbsttest mit einer erzeugten Schrift")
    args = parser.parse_args()

    try:
        import fontTools  # noqa: F401
    except ImportError:
        print("fonttools fehlt: pip install fonttools brotli", file=sys.stderr)
        return 1

    if args.demo:
        demo()
        return 0
    if not args.source or not args.source.is_dir() or (not args.report and not args.target):
        parser.error("Quellordner und Zielordner angeben (oder --demo)")

    result = run(args.source, args.target or Path("."), args.text, args.report, args.display, args.url_prefix)
    print_report(result, args.report)
    return 1 if result["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
