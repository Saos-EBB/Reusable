#!/usr/bin/env python3
"""
Tastatur/Maus per evdev exklusiv greifen (Kiosk-App mit sicherem Ausstieg)

Wozu:      Eine Vollbild-App (Kinder-Tastaturspiel, Kiosk, Messestand) soll alle Eingaben einer
           Tastatur und Maus bekommen, ohne dass sie beim restlichen System ankommen: kein
           Alt+Tab, kein Super, kein Klick daneben. `grab()` belegt das Gerät exklusiv.
Ablauf:    1. Alle /dev/input/event* öffnen und nach Namensteil bzw. Fähigkeiten einordnen
              (Wunsch-Tastatur, interne Tastatur als Ersatz, Zeigegeräte).
           2. Prüfen, dass mindestens ein Gerät Esc senden kann, sonst gibt es keinen Ausstieg.
           3. `grab()` auf alle; im `finally` IMMER `ungrab()` + `close()`.
           4. Events lesen: Variante A `select` im Frame-Loop, Variante B ein Thread je Gerät
              mit `read_loop()` in eine Queue.
           5. Ausstieg: Esc 5 Sekunden halten. SIGTERM/SIGINT werden zu SystemExit, damit das
              `finally` auch bei `kill <pid>` läuft.
Herkunft:  eigenes Projekt (privat): oskalizer.py (select-Variante, Gerätesuche, Ausstieg);
           kid-input-guard: guard.py (Thread+Queue-Variante)
Braucht:   Linux, python-evdev (`pip install evdev`), Leserecht auf /dev/input/* (Gruppe `input`).
           Die Zeichenfläche (im Original pygame im Vollbild) ist hier weggelassen: An der mit
           "ZEICHNEN" markierten Stelle steht sonst der Render-Schritt.
Starten:   python3 evdev-geraete-exklusiv-greifen.py --selftest      (ohne Hardware, ohne evdev)
           python3 evdev-geraete-exklusiv-greifen.py "tastaturname"  (greift wirklich!)
Geprüft:   teilweise, am 2026-11-16 mit `python3 evdev-geraete-exklusiv-greifen.py --selftest`:
           Einordnung, Greifen/Freigeben und Halte-Ausstieg laufen gegen Fake-Geräte.
           Der echte Grab ist nicht geprüft (kein /dev/input und kein evdev in der Prüfumgebung).
"""
import glob
import os
import queue
import select
import signal
import sys
import threading
import time

# Konstanten aus <linux/input-event-codes.h>. Selbst definiert, damit der Selbsttest ohne
# evdev läuft; im echten Programm nimmt man `evdev.ecodes.KEY_ESC` usw.
EV_KEY, EV_REL = 0x01, 0x02
KEY_ESC, KEY_A, BTN_LEFT = 1, 30, 0x110
BUS_I8042 = 0x11          # PS/2-Controller: daran hängt die eingebaute Laptop-Tastatur

EXIT_HOLD_SECONDS = 5.0
FPS = 60


# --- Geräte finden --------------------------------------------------------------------------

def keys_of(device):
    return device.capabilities().get(EV_KEY, [])


def is_pointer(device):
    """Maus/Touchpad: relative Achsen UND linke Maustaste. Nur EV_REL reicht nicht,
    auch manche Tastaturen melden ein Scrollrad."""
    return EV_REL in device.capabilities() and BTN_LEFT in keys_of(device)


def is_internal_keyboard(device):
    return device.info.bustype == BUS_I8042 and KEY_A in keys_of(device) and KEY_ESC in keys_of(device)


def open_all():
    """Öffnet alle Event-Nodes. Bewusst glob statt evdev.list_devices(): Letzteres lässt
    Geräte ohne Leserecht stumm weg, und man sucht ewig, warum "keine Tastatur da ist"."""
    import evdev
    devices, denied = [], 0
    for path in sorted(glob.glob("/dev/input/event*")):
        try:
            devices.append(evdev.InputDevice(path))
        except PermissionError:
            denied += 1
        except OSError:
            pass                      # Gerät gerade abgezogen
    return devices, denied


def classify(devices, name_part, with_pointers=True):
    """Liefert (keyboards, pointers) und schließt alles, was nicht gebraucht wird.
    Eine Tastatur meldet oft mehrere Event-Nodes unter demselben Namen (Tasten, Medientasten,
    Makros): ALLE nehmen, sonst rutschen z. B. die Lautstärketasten am Grab vorbei."""
    wanted, internal, pointers = [], [], []
    needle = name_part.lower()
    for device in devices:
        if needle and needle in device.name.lower():
            wanted.append(device)
        elif is_internal_keyboard(device):
            internal.append(device)
        elif with_pointers and is_pointer(device):
            pointers.append(device)
        else:
            device.close()
    if wanted:
        release_all(internal)         # die Laptop-Tastatur bleibt dann für den Erwachsenen frei
        return wanted, pointers
    return internal, pointers         # Wunsch-Tastatur nicht angesteckt: interne als Ersatz


# --- Greifen und Freigeben ------------------------------------------------------------------

def grab_all(devices):
    grabbed = []
    for device in devices:
        try:
            device.grab()             # EVIOCGRAB: ab jetzt bekommt nur dieser Prozess die Events
        except OSError as exc:        # z. B. EBUSY, wenn schon ein anderes Programm greift
            print(f"  ! {device.path}: grab fehlgeschlagen: {exc}", file=sys.stderr)
            device.close()
            continue
        grabbed.append(device)
    return grabbed


def release_all(devices):
    """Muss IMMER laufen. Bleibt der Grab stehen, ist die Tastatur für die ganze Sitzung tot.
    (Stirbt der Prozess ganz, gibt der Kernel den Grab mit dem Dateideskriptor frei; hängt er
    nur, hilft allein `kill` von einem anderen Gerät oder per SSH.)"""
    for device in devices:
        for action in (device.ungrab, device.close):
            try:
                action()
            except Exception:
                pass                  # ein abgezogenes Gerät darf die Freigabe der anderen nicht stoppen


# --- Ausstieg: Esc halten -------------------------------------------------------------------

class HoldToExit:
    """Esc muss am Stück gehalten werden. Kurzes Drücken (Kinderhand) beendet nichts."""

    def __init__(self, seconds=EXIT_HOLD_SECONDS):
        self.seconds = seconds
        self.since = None

    def feed(self, code, value, now):
        if code != KEY_ESC:
            return
        if value == 1:                # 1 = gedrückt, 0 = losgelassen, 2 = Autorepeat
            self.since = now
        elif value == 0:
            self.since = None
        # value == 2 ändert nichts: Der Repeat darf die Uhr nicht neu starten.

    def progress(self, now):
        """0.0 bis 1.0, zum Zeichnen eines Fortschrittsrings: So sieht man, dass Esc "zieht"."""
        if self.since is None:
            return 0.0
        return min(1.0, (now - self.since) / self.seconds)


# --- Variante A: select im Frame-Loop -------------------------------------------------------

def run_with_select(devices, on_key, clock=time.monotonic):
    """Ein Thread. Pro Frame fragt select mit Timeout 0, welche Geräte Daten haben; die
    Schleife blockiert nie und kann daneben zeichnen."""
    by_fd = {device.fd: device for device in devices}
    hold = HoldToExit()
    while True:
        now = clock()
        ready, _, _ = select.select(list(by_fd), [], [], 0)
        for fd in ready:
            try:
                for event in by_fd[fd].read():
                    if event.type != EV_KEY:
                        continue
                    hold.feed(event.code, event.value, now)
                    if event.value == 1:          # nur Key-Down, keine Repeats
                        on_key(event.code)
            except OSError:
                pass                  # BlockingIOError oder Gerät kurz weg
        if hold.progress(now) >= 1.0:
            return
        # ZEICHNEN: Bild aufbauen, hold.progress(now) als Ring anzeigen, flip.
        time.sleep(1 / FPS)


# --- Variante B: ein Thread je Gerät, Queue zum Hauptthread ---------------------------------

def start_reader_threads(devices):
    """Einfacher, wenn die Hauptschleife einem Framework gehört, das keine fremden
    Dateideskriptoren abfragt. `read_loop()` blockiert im Thread, die Queue entkoppelt.
    daemon=True, weil read_loop sonst das Prozessende aufhält."""
    events = queue.Queue()

    def pump(device):
        try:
            for event in device.read_loop():
                events.put(event)
        except OSError:
            pass                      # Gerät abgezogen oder beim Beenden geschlossen

    for device in devices:
        threading.Thread(target=pump, args=(device,), daemon=True).start()
    return events


def drain(events, hold, on_key, now):
    """Im Hauptthread einmal pro Frame aufrufen."""
    while True:
        try:
            event = events.get_nowait()
        except queue.Empty:
            return
        if event.type == EV_KEY:
            hold.feed(event.code, event.value, now)
            if event.value == 1:
                on_key(event.code)


# --- Programm -------------------------------------------------------------------------------

def main(name_part):
    def bail(signum, frame):
        raise SystemExit(0)           # macht aus dem Signal eine Exception: `finally` läuft

    signal.signal(signal.SIGTERM, bail)
    signal.signal(signal.SIGINT, bail)

    devices, denied = open_all()
    keyboards, pointers = classify(devices, name_part)
    if not keyboards:
        release_all(pointers)
        if denied:
            print("Keine Rechte auf /dev/input/*:  sudo usermod -aG input $USER  (neu einloggen)",
                  file=sys.stderr)
        else:
            print(f"Keine Tastatur mit '{name_part}' im Namen und keine interne.", file=sys.stderr)
        return 1

    grabbed = grab_all(keyboards) + grab_all(pointers)
    try:
        # Erst NACH dem Greifen prüfen: Zählt nur, was wirklich gegriffen wurde.
        if not any(KEY_ESC in keys_of(d) for d in grabbed):
            print("Kein gegriffenes Gerät kann Esc senden: kein Ausstieg möglich.", file=sys.stderr)
            return 1
        print(f"Läuft. Beenden: Esc {EXIT_HOLD_SECONDS:.0f} s halten. Notausgang: kill {os.getpid()}")
        run_with_select(grabbed, on_key=lambda code: print("Taste", code))
    finally:
        release_all(grabbed)
        print("Geräte freigegeben.")
    return 0


# --- Selbsttest ohne Hardware ---------------------------------------------------------------

def selftest():
    class Info:
        def __init__(self, bustype):
            self.bustype = bustype

    class FakeDevice:
        def __init__(self, name, caps, bustype=0x03, busy=False):
            self.name, self.path, self._caps, self.info = name, f"/dev/input/{name}", caps, Info(bustype)
            self.busy, self.grabbed, self.closed = busy, False, False

        def capabilities(self):
            return self._caps

        def grab(self):
            if self.busy:
                raise OSError(16, "Device or resource busy")
            self.grabbed = True

        def ungrab(self):
            if not self.grabbed:
                raise OSError("nicht gegriffen")   # wie evdev: darf release_all nicht stören
            self.grabbed = False

        def close(self):
            self.closed = True

    def make():
        return [
            FakeDevice("Acme Board", {EV_KEY: [KEY_ESC, KEY_A]}),
            FakeDevice("Acme Board Consumer Control", {EV_KEY: [164]}),          # Medientasten
            FakeDevice("AT Translated Set 2 keyboard", {EV_KEY: [KEY_ESC, KEY_A]}, bustype=BUS_I8042),
            FakeDevice("Mouse", {EV_KEY: [BTN_LEFT], EV_REL: [0, 1]}),
            FakeDevice("Power Button", {EV_KEY: [116]}),
        ]

    # Wunsch-Tastatur da: beide Nodes, interne bleibt frei (geschlossen), Unbeteiligtes zu.
    devices = make()
    keyboards, pointers = classify(devices, "acme")
    assert [d.name for d in keyboards] == ["Acme Board", "Acme Board Consumer Control"]
    assert [d.name for d in pointers] == ["Mouse"]
    assert devices[2].closed and devices[4].closed

    # Wunsch-Tastatur fehlt: interne als Ersatz.
    keyboards, _ = classify(make(), "gibtsnicht")
    assert [d.name for d in keyboards] == ["AT Translated Set 2 keyboard"]

    # Greifen: ein belegtes Gerät fällt raus, der Rest wird gegriffen und sicher freigegeben.
    devices = make()
    devices[1].busy = True
    grabbed = grab_all(devices[:2])
    assert grabbed == [devices[0]] and devices[1].closed
    try:
        raise SystemExit(0)           # so kommt ein SIGTERM im Programm an
    except SystemExit:
        pass
    finally:
        release_all(devices[:2])      # devices[1] war nie gegriffen: darf nicht stören
    assert not devices[0].grabbed and devices[0].closed

    # Halten: Loslassen setzt zurück, Autorepeat nicht.
    hold = HoldToExit(5.0)
    hold.feed(KEY_ESC, 1, 0.0)
    hold.feed(KEY_ESC, 0, 3.0)
    assert hold.progress(4.0) == 0.0
    hold.feed(KEY_ESC, 1, 10.0)
    hold.feed(KEY_ESC, 2, 12.0)
    assert hold.progress(12.5) == 0.5 and hold.progress(15.0) == 1.0

    # Variante B: Queue leeren.
    class Event:
        def __init__(self, code, value):
            self.type, self.code, self.value = EV_KEY, code, value

    events, seen = queue.Queue(), []
    for event in (Event(KEY_A, 1), Event(KEY_A, 2), Event(KEY_A, 0)):
        events.put(event)
    drain(events, HoldToExit(), seen.append, 0.0)
    assert seen == [KEY_A]
    print("Selbsttest ok")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("Aufruf: evdev-geraete-exklusiv-greifen.py --selftest | <Teil des Tastaturnamens>")
    if sys.argv[1] == "--selftest":
        selftest()
    else:
        sys.exit(main(sys.argv[1]))
