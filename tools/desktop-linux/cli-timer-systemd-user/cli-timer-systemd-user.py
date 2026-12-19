#!/usr/bin/env python3
"""
Bildschirm-Blitz für den CLI-Timer: jedes Display kurz einfärben, optional mit Text

Wozu:      Eine Benachrichtigung, die man nicht übersieht: beim Ablauf des Timers (Shell-Skript daneben)
           leuchten alle Bildschirme kurz in einer Farbe auf. Das Fenster nimmt keinen Fokus und keine
           Mausklicks an, man tippt also ungestört weiter.
Ablauf:    1. Argumente lesen: Dauer in Sekunden, Farbe als #rrggbb, optional --text.
           2. Schriftfarbe passend zum Hintergrund wählen (hell -> schwarz, dunkel -> weiß).
           3. Pro Bildschirm ein rahmenloses Vollbildfenster über allem öffnen.
           4. Ein Einmal-Timer beendet die Anwendung nach der Dauer.
Herkunft:  eigenes Projekt (privat): bin/pinkflash; die Wahl der Schriftfarbe je Hintergrund stammt aus bin/timer
           (dort als feste Zuordnung pro Farbe, hier berechnet)
Braucht:   Python 3.10+, PySide6 (pip install PySide6), ein laufendes Wayland/X11
Starten:   python3 cli-timer-systemd-user.py 0.3 '#ff2dbe' [--text "Tee ist fertig"]
           python3 cli-timer-systemd-user.py --test      (prüft die Teile ohne Fenster, braucht kein PySide6)
Geprüft:   syntax, am 2026-11-16 mit `python3 -m py_compile` und `python3 cli-timer-systemd-user.py --test`
           (Argumente, Farbprüfung, Wahl der Schriftfarbe). PySide6 und ein Display gibt es in der
           Prüfumgebung nicht: das Fenster selbst wurde NICHT geöffnet.

Fallstricke:
- Qt erst in der Funktion importieren, die das Fenster öffnet. So laufen --help und --test auch ohne
  PySide6, und ein fehlendes Paket gibt eine lesbare Meldung statt eines Tracebacks.
- Die Fenster in einer Liste festhalten. Ohne Referenz räumt Python sie sofort wieder ab.
- WindowTransparentForInput + WindowDoesNotAcceptFocus + WA_ShowWithoutActivating: sonst landet der
  nächste Tastendruck im Blitz-Fenster statt im Editor.
- Die Farbe kommt von außen und landet in einem Stylesheet: nur #rrggbb zulassen.
- "Hell oder dunkel" nicht am Mittelwert von R, G, B festmachen: Grün wirkt viel heller als Blau.
  Die relative Helligkeit nach WCAG gewichtet die Kanäle (Grün 0,72, Rot 0,21, Blau 0,07).
- Unter Wayland entscheidet der Compositor, ob "immer oben" und Vollbild auf einem bestimmten Bildschirm
  wirklich gelten. Im Original lief es unter Hyprland.
"""
import argparse
import re
import sys


def parse_color(value: str) -> str:
    """Nur #rrggbb annehmen; als argparse-Typ benutzt, daher ArgumentTypeError."""
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        raise argparse.ArgumentTypeError(f"Farbe als #rrggbb angeben, nicht {value!r}")
    return value.lower()


def text_color_for(background: str) -> str:
    """Schwarz oder Weiß, je nachdem, was auf dem Hintergrund den größeren Kontrast hat (WCAG-Formel)."""
    def linear(channel: int) -> float:
        # sRGB-Werte sind nicht linear zur Lichtmenge; erst zurückrechnen, dann gewichten.
        c = channel / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    red, green, blue = (linear(int(background[i:i + 2], 16)) for i in (1, 3, 5))
    luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue      # 0 = schwarz, 1 = weiß
    # Ab dieser Helligkeit ist der Kontrast zu Schwarz größer als der zu Weiß.
    return "#000000" if luminance > 0.179 else "#ffffff"


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Lässt alle Bildschirme kurz in einer Farbe aufblitzen.")
    parser.add_argument("seconds", nargs="?", type=float, default=0.3, help="Dauer (Standard 0.3)")
    parser.add_argument("color", nargs="?", type=parse_color, default="#ff2dbe", help="#rrggbb")
    parser.add_argument("--text", default="", help="Text, der mittig angezeigt wird")
    args = parser.parse_args(argv)
    if not 0 < args.seconds <= 60:
        parser.error("Dauer zwischen 0 und 60 Sekunden")   # ein Tippfehler soll nicht minutenlang blenden
    return args


def flash(seconds: float, color: str, text: str) -> int:
    try:
        from PySide6.QtCore import Qt, QTimer
        from PySide6.QtWidgets import QApplication, QLabel
    except ImportError:
        print("PySide6 fehlt: pip install PySide6", file=sys.stderr)
        return 1

    app = QApplication(sys.argv[:1])
    windows = []   # Referenzen halten, sonst verschwinden die Fenster sofort
    for screen in app.screens():
        window = QLabel(text)   # QLabel ist ein QWidget mit Text; ohne Text einfach eine Farbfläche
        window.setAlignment(Qt.AlignmentFlag.AlignCenter)
        window.setWindowFlags(
            Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.Tool
            | Qt.WindowType.WindowTransparentForInput | Qt.WindowType.WindowDoesNotAcceptFocus)
        window.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
        window.setStyleSheet(f"background:{color}; color:{text_color_for(color)}; font-size:48px; font-weight:bold;")
        window.setScreen(screen)
        window.setGeometry(screen.geometry())
        window.showFullScreen()
        windows.append(window)

    # Mit Text länger stehen lassen, damit man ihn lesen kann.
    duration_ms = int(max(seconds, 3.0 if text else 0) * 1000)
    QTimer.singleShot(duration_ms, app.quit)
    return app.exec()


def self_test() -> None:
    assert text_color_for("#ff2dbe") == "#000000"      # kräftiges Pink: schwarz
    assert text_color_for("#89cff0") == "#000000"      # Babyblau
    assert text_color_for("#a6ff00") == "#000000"      # Lime
    assert text_color_for("#7b1230") == "#ffffff"      # dunkles Kirschrot: weiß, schwarz wäre unlesbar
    assert text_color_for("#0000ff") == "#ffffff"      # reines Blau wirkt dunkel, obwohl ein Kanal voll ist
    assert text_color_for("#00ff00") == "#000000"      # reines Grün wirkt hell

    args = parse_args(["0.5", "#A6FF00", "--text", "Tee"])
    assert (args.seconds, args.color, args.text) == (0.5, "#a6ff00", "Tee")
    assert parse_args([]).color == "#ff2dbe"
    for bad in (["0.3", "red"], ["0.3", "#fff; margin:0"], ["0"], ["600"]):
        try:
            sys.stderr = open("/dev/null", "w")        # argparse druckt die Fehlermeldung selbst
            parse_args(bad)
        except SystemExit as stop:
            assert stop.code == 2
        else:
            raise AssertionError(f"{bad} hätte abgelehnt werden müssen")
        finally:
            sys.stderr.close()
            sys.stderr = sys.__stderr__
    print("Selbsttest ok (ohne Fenster)")


if __name__ == "__main__":
    if sys.argv[1:] == ["--test"]:
        self_test()
    else:
        options = parse_args(sys.argv[1:])
        sys.exit(flash(options.seconds, options.color, options.text))
