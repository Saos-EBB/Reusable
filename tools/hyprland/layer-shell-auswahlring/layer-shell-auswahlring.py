#!/usr/bin/env python3
"""
Auswahl-Ring als Overlay unter Wayland (GTK Layer Shell + Cairo), zweiter Aufruf schließt

Wozu:      Ein Schnellmenü, das per Tastenkürzel über allem erscheint: Einträge im Kreis, mit
           Mausrad oder Pfeilen drehen, Enter wählt. Unter Wayland kann sich ein normales Fenster
           nicht selbst über alles legen oder die Tastatur an sich ziehen; das geht nur über das
           Layer-Shell-Protokoll (wie Leisten und Sperrbildschirme es nutzen).
Ablauf:    1. PID-Datei prüfen: Läuft schon ein Ring, ihn beenden und selbst aufhören. So öffnet
              und schließt dieselbe Taste.
           2. Fenster zur Layer-Fläche machen: Ebene OVERLAY, an allen vier Kanten verankert
              (= ganzer Bildschirm), Tastatur exklusiv.
           3. Mit Cairo zeichnen: Die Einträge liegen auf einem Kreis, der gewählte steht oben.
           4. Die Auswahl springt ganzzahlig, der gezeichnete Winkel läuft ihr pro Frame ein
              Stück nach (weiche Drehung ohne Animations-Bibliothek).
Herkunft:  eigenes Projekt (privat): bin/saos-ring
Braucht:   Wayland-Compositor mit wlr-layer-shell (Hyprland, Sway; nicht GNOME), PyGObject,
           GTK 3, gtk-layer-shell (Arch: gtk-layer-shell, Debian: gir1.2-gtklayershell-0.1), pycairo.
Starten:   python3 layer-shell-auswahlring.py              (an eine Taste binden)
           python3 layer-shell-auswahlring.py --selftest   (ohne Wayland und GTK)
Geprüft:   teilweise, am 2026-11-16 mit `python3 layer-shell-auswahlring.py --selftest` und
           `python3 -m py_compile`: PID-Umschalter (mit echtem Kindprozess), Kreisgeometrie und
           Nachlauf des Winkels. Das Fenster selbst ist nicht geprüft (kein Wayland, kein GTK).
"""
import math
import os
import signal
import subprocess
import sys
import tempfile
import time

ITEMS = [("net", "NET", "Netzwerk"), ("bat", "BAT", "Akku"), ("vol", "VOL", "Lautstärke"),
         ("bt", "BT", "Bluetooth"), ("ports", "PORTS", "Offene Ports")]
MARKER = "layer-shell-auswahlring"     # Teil der eigenen Kommandozeile, siehe toggle_running
PID_FILE = os.path.join(os.environ.get("XDG_RUNTIME_DIR", "/tmp"), "auswahlring.pid")
RADIUS = 200
FOLLOW = 0.25                          # Anteil des Restwegs pro Frame


# --- Umschalter über PID-Datei ----------------------------------------------------------------

def toggle_running(pid_file=PID_FILE, marker=MARKER):
    """True, wenn schon eine Instanz lief (sie bekommt SIGTERM, der Aufrufer beendet sich).
    Die PID allein reicht nicht: Nach einem Absturz bleibt die Datei liegen, und die Nummer
    gehört später vielleicht einem fremden Prozess. Deshalb in /proc/<pid>/cmdline nachsehen,
    ob dort wirklich dieses Programm läuft, bevor ein Signal rausgeht."""
    try:
        with open(pid_file) as handle:
            pid = int(handle.read())
        with open(f"/proc/{pid}/cmdline", "rb") as handle:
            if marker.encode() not in handle.read():
                return False
        os.kill(pid, signal.SIGTERM)
        return True
    except (OSError, ValueError):      # keine Datei, Unsinn darin, Prozess schon weg
        return False


def write_pid(pid_file=PID_FILE, pid=None):
    with open(pid_file, "w") as handle:
        handle.write(str(pid or os.getpid()))


# --- Geometrie und Nachlauf (ohne GTK prüfbar) ------------------------------------------------

def follow(shown, target):
    """Ein Frame: `shown` rückt um einen festen Anteil auf `target` zu. Das ergibt von selbst
    ein Abbremsen am Ziel. `target` wird nie auf 0..n-1 zurückgefaltet: Sonst spränge die
    Anzeige beim Übergang vom letzten zum ersten Eintrag einmal rückwärts um den ganzen Kreis."""
    diff = target - shown
    return target if abs(diff) < 0.001 else shown + diff * FOLLOW


def item_positions(count, shown, cx, cy, radius=RADIUS):
    """Mittelpunkt jedes Eintrags. -pi/2 dreht den Nullpunkt nach oben (Cairo: 0 = rechts,
    y wächst nach unten), der Eintrag mit Index == shown steht also oben."""
    positions = []
    for index in range(count):
        angle = (index - shown) / count * 2 * math.pi - math.pi / 2
        positions.append((cx + radius * math.cos(angle), cy + radius * math.sin(angle)))
    return positions


def hit(positions, x, y, hit_radius=45):
    for index, (px, py) in enumerate(positions):
        if math.hypot(x - px, y - py) <= hit_radius:
            return index
    return None


# --- Fenster ------------------------------------------------------------------------------------

def run_window():
    # Importe erst hier, damit der Selbsttest ohne GTK läuft.
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("GtkLayerShell", "0.1")   # nur GTK 3; für GTK 4 heißt das Paket gtk4-layer-shell
    from gi.repository import Gdk, GLib, Gtk, GtkLayerShell

    class Ring(Gtk.Window):
        def __init__(self):
            super().__init__()
            self.choice = 0            # läuft unbegrenzt hoch/runter, Index = choice % len(ITEMS)
            self.shown = 0.0
            self.positions = []
            self.wheel = 0.0

            # Muss VOR dem ersten Anzeigen passieren: Danach ist das Fenster schon ein
            # normales Toplevel und lässt sich nicht mehr umwidmen.
            GtkLayerShell.init_for_window(self)
            GtkLayerShell.set_layer(self, GtkLayerShell.Layer.OVERLAY)       # über Vollbildfenstern
            GtkLayerShell.set_namespace(self, "auswahlring")                # für Compositor-Regeln (Blur)
            # EXCLUSIVE: Alle Tasten gehen an den Ring, solange er offen ist. Mit ON_DEMAND
            # müsste man ihn erst anklicken, und ein Kürzel-Menü wäre witzlos.
            GtkLayerShell.set_keyboard_mode(self, GtkLayerShell.KeyboardMode.EXCLUSIVE)
            GtkLayerShell.set_exclusive_zone(self, -1)                      # auch über die Leiste zeichnen
            # An allen vier Kanten verankert = Fläche füllt den Bildschirm. Der Rest bleibt
            # durchsichtig; so dreht das Mausrad überall und ein Klick daneben schließt.
            for edge in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM,
                         GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
                GtkLayerShell.set_anchor(self, edge, True)

            # Durchsichtigkeit: RGBA-Visual + app_paintable, sonst malt GTK einen deckenden Grund.
            self.set_app_paintable(True)
            visual = self.get_screen().get_rgba_visual()
            if visual:
                self.set_visual(visual)

            self.area = Gtk.DrawingArea()
            self.add(self.area)
            self.area.connect("draw", self.draw)
            self.add_events(Gdk.EventMask.SCROLL_MASK | Gdk.EventMask.SMOOTH_SCROLL_MASK
                            | Gdk.EventMask.BUTTON_PRESS_MASK)
            self.connect("scroll-event", self.scrolled)
            self.connect("button-press-event", self.clicked)
            self.connect("key-press-event", self.key)
            self.connect("destroy", Gtk.main_quit)
            GLib.timeout_add(16, self.tick)                                 # ~60 Bilder/s

        def tick(self):
            new = follow(self.shown, self.choice)
            if new != self.shown:      # nur neu zeichnen, solange sich etwas bewegt
                self.shown = new
                self.area.queue_draw()
            return True                # True = Timer läuft weiter

        def pick(self, index):
            print(ITEMS[index % len(ITEMS)][0], flush=True)   # hier: Programm starten, Kachel öffnen ...
            self.destroy()

        def scrolled(self, _widget, event):
            if event.direction == Gdk.ScrollDirection.SMOOTH:
                # Touchpad liefert Bruchteile: sammeln und je ganzer Raste einen Schritt gehen.
                self.wheel += event.delta_y
                while abs(self.wheel) >= 1:
                    step = 1 if self.wheel > 0 else -1
                    self.choice += step
                    self.wheel -= step
            elif event.direction in (Gdk.ScrollDirection.DOWN, Gdk.ScrollDirection.RIGHT):
                self.choice += 1
            elif event.direction in (Gdk.ScrollDirection.UP, Gdk.ScrollDirection.LEFT):
                self.choice -= 1
            return True

        def clicked(self, _widget, event):
            index = hit(self.positions, event.x, event.y) if event.button == 1 else None
            if index is None:
                self.destroy()
            else:
                self.pick(index)
            return True

        def key(self, _widget, event):
            k = event.keyval
            if k == Gdk.KEY_Escape:
                self.destroy()
            elif k in (Gdk.KEY_Right, Gdk.KEY_Down, Gdk.KEY_j, Gdk.KEY_Tab):
                self.choice += 1
            elif k in (Gdk.KEY_Left, Gdk.KEY_Up, Gdk.KEY_k, Gdk.KEY_ISO_Left_Tab):
                self.choice -= 1
            elif k in (Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space):
                self.pick(self.choice)
            elif Gdk.KEY_1 <= k < Gdk.KEY_1 + len(ITEMS):
                self.pick(k - Gdk.KEY_1)
            return True

        def draw(self, _widget, c):
            import cairo
            size = self.area.get_allocation()
            # OPERATOR_SOURCE ersetzt den Inhalt samt Alpha. Mit dem üblichen OVER würde sich der
            # halbdurchsichtige Grund Bild für Bild aufaddieren, bis er deckend ist.
            c.set_operator(cairo.OPERATOR_SOURCE)
            c.set_source_rgba(0.03, 0.03, 0.04, 0.55)
            c.paint()
            c.set_operator(cairo.OPERATOR_OVER)

            cx, cy = size.width / 2, size.height / 2
            self.positions = item_positions(len(ITEMS), self.shown, cx, cy)
            chosen = self.choice % len(ITEMS)
            for index, (x, y) in enumerate(self.positions):
                radius = 50 if index == chosen else 40
                c.arc(x, y, radius, 0, 2 * math.pi)
                c.set_source_rgb(*((0.8, 0.34, 1.0) if index == chosen else (0.03, 0.03, 0.04)))
                c.fill_preserve()
                c.set_source_rgb(0.62, 0.34, 1.0)
                c.set_line_width(1.5)
                c.stroke()
                self.text(c, ITEMS[index][1], x, y, (0.03, 0.03, 0.04) if index == chosen else (0.96, 0.96, 0.96))
            self.text(c, ITEMS[chosen][2], cx, cy, (0.96, 0.96, 0.96), 22)
            return False

        @staticmethod
        def text(c, label, x, y, color, size=14):
            c.set_font_size(size)
            m = c.text_extents(label)
            c.move_to(x - (m.width / 2 + m.x_bearing), y - (m.height / 2 + m.y_bearing))
            c.set_source_rgb(*color)
            c.show_text(label)
            # show_text lässt den Stift am Textende stehen: Ohne new_path zieht der nächste
            # arc() eine Linie von dort zum Kreis.
            c.new_path()

    # SIGTERM (vom zweiten Aufruf) über die GLib-Schleife annehmen: Ein normaler Python-
    # Signalhandler läuft erst, wenn die C-Schleife von selbst wieder in Python landet.
    # Neuere PyGObject-Versionen: `from gi.repository import GLibUnix; GLibUnix.signal_add(...)`.
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, Gtk.main_quit)
    Ring().show_all()
    Gtk.main()


def main():
    if toggle_running():
        return 0
    write_pid()
    try:
        run_window()
    finally:
        try:                           # nur die eigene Datei wegräumen
            with open(PID_FILE) as handle:
                if handle.read() == str(os.getpid()):
                    os.unlink(PID_FILE)
        except OSError:
            pass
    return 0


def selftest():
    with tempfile.TemporaryDirectory() as tmp:
        pid_file = os.path.join(tmp, "ring.pid")
        assert toggle_running(pid_file) is False               # keine Datei

        # Laufende Instanz: Kindprozess mit dem Marker in der Kommandozeile
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", MARKER])
        write_pid(pid_file, child.pid)
        assert toggle_running(pid_file) is True
        assert child.wait(timeout=5) == -signal.SIGTERM

        # Veraltete Datei: Die PID gehört inzwischen einem fremden Prozess, er bleibt unbehelligt.
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            write_pid(pid_file, other.pid)
            assert toggle_running(pid_file) is False
            time.sleep(0.1)
            assert other.poll() is None
        finally:
            other.kill()
            other.wait()

        with open(pid_file, "w") as handle:
            handle.write("kaputt")
        assert toggle_running(pid_file) is False

    # Gewählter Eintrag steht oben, der Rest gleichmäßig auf dem Kreis
    positions = item_positions(4, 0, 500, 400, radius=200)
    rounded = [(round(x), round(y)) for x, y in positions]
    assert rounded == [(500, 200), (700, 400), (500, 600), (300, 400)]
    assert [round(v) for v in item_positions(4, 1, 500, 400, radius=200)[1]] == [500, 200]
    assert hit(positions, 510, 210) == 0 and hit(positions, 500, 400) is None

    # Nachlauf: nähert sich an, überschießt nicht, kommt an
    shown, steps = 0.0, 0
    while shown != 3:
        new = follow(shown, 3)
        assert shown < new <= 3
        shown, steps = new, steps + 1
    assert 20 < steps < 40                                     # gut eine halbe Sekunde bei 60 Bildern/s
    # Vom letzten zum ersten Eintrag: choice geht auf 5 statt 0, die Drehung bleibt ein Schritt
    assert 4 < follow(4.0, 5) < 5
    print("Selbsttest ok")


if __name__ == "__main__":
    if sys.argv[1:] == ["--selftest"]:
        selftest()
    else:
        sys.exit(main())
