#!/usr/bin/env python3
"""
Tastatur-LEDs ohne Hersteller-Software: HID-Feature-Reports direkt über /dev/hidraw

Wozu:      Die Beleuchtung einer USB-Tastatur lässt sich meist nur mit dem Hersteller-Programm
           (oder OpenRGB) steuern. Kennt man das Protokoll, genügen ein paar Zeilen Python:
           Linux reicht rohe HID-Reports über /dev/hidrawN durch.
Ablauf:    1. Gerät suchen: /sys/class/hidraw/*/device/uevent enthält HID_ID=<bus>:<vendor>:<product>
              und in HID_PHYS die Interface-Nummer.
           2. /dev/hidrawN mit O_RDWR öffnen.
           3. Report bauen (Aufbau ist herstellerspezifisch, hier: Kopf + Nutzdaten + XOR-Prüfsumme).
           4. Mit ioctl HIDIOCSFEATURE als Feature-Report senden; die ioctl-Nummer hängt von der
              Länge ab und wird selbst zusammengesetzt.
           5. Darauf Effekte bauen: pro Bild eine Farbmatrix senden (Welle, "gedrückte Taste leuchtet").
Herkunft:  eigenes Projekt (privat): bin/kb-rgb
Braucht:   Linux, Python 3 (nur Standardbibliothek). Schreibrecht auf /dev/hidrawN: per udev-Regel
           (`KERNEL=="hidraw*", ATTRS{idVendor}=="1234", MODE="0660", GROUP="input"`) oder root.
Starten:   python3 tastatur-leds-hidraw.py --selftest          (ohne Hardware)
           python3 tastatur-leds-hidraw.py ff0080              (alle Tasten in dieser Farbe)
Geprüft:   teilweise, am 2026-11-16 mit `python3 tastatur-leds-hidraw.py --selftest` (Python 3.13):
           Gerätesuche gegen einen nachgebauten sysfs-Baum, ioctl-Nummer, Report-Aufbau, Wellenfarben
           und der Socket-Ausweichweg. Das Senden an eine echte Tastatur ist nicht geprüft.
"""
import fcntl
import glob
import os
import select
import socket
import sys
import tempfile
import time

# Platzhalter: eigene IDs mit `lsusb` nachsehen. In uevent stehen sie achtstellig und groß.
VENDOR_ID, PRODUCT_ID = "00001234", "0000ABCD"
CONTROL_INTERFACE = "input2"
ROWS, COLS = 6, 18
REPORT_LENGTH = 90


def find_hidraw(vendor=VENDOR_ID, product=PRODUCT_ID, interface=CONTROL_INTERFACE,
                sys_root="/sys/class/hidraw"):
    """Eine Tastatur meldet mehrere HID-Interfaces (Tasten, Medientasten, Steuerung) und damit
    mehrere hidraw-Nodes mit DERSELBEN Vendor/Product-ID. Befehle nimmt nur das Steuer-Interface
    an; die anderen schlucken sie kommentarlos. Deshalb zusätzlich auf HID_PHYS=.../inputN prüfen.
    Welches N es ist, findet man durch Ausprobieren oder im Quelltext von OpenRazer/OpenRGB."""
    for node in sorted(glob.glob(f"{sys_root}/hidraw*")):
        try:
            with open(f"{node}/device/uevent") as handle:
                uevent = handle.read()
        except OSError:
            continue
        # 0003 = Bus USB (0005 wäre Bluetooth)
        if f"HID_ID=0003:{vendor}:{product}" in uevent and uevent.rstrip().split("/")[-1].startswith(interface):
            return "/dev/" + os.path.basename(node)
    return None


def hidiocsfeature(length):
    """ioctl-Nummer für "Feature-Report der Länge `length` setzen".
    Entspricht dem C-Makro HIDIOCSFEATURE(len) = _IOC(_IOC_WRITE|_IOC_READ, 'H', 0x06, len):
    Richtung (2 Bit) | Größe (14 Bit) | Typ (8 Bit) | Nummer (8 Bit). Python kennt das Makro
    nicht, und weil die Länge in der Nummer steckt, gibt es auch keine feste Konstante."""
    return (3 << 30) | (length << 16) | (ord("H") << 8) | 0x06


def build_report(command_class, command_id, args, transaction_id=0x1F):
    """Beispiel für einen herstellerspezifischen Aufbau (so bei vielen Gaming-Tastaturen):
    Byte 1 Transaktions-ID, 5 Länge der Nutzdaten, 6 Befehlsklasse, 7 Befehl, ab 8 Nutzdaten,
    Byte 88 XOR über die Bytes 2..87. Stimmt die Prüfsumme nicht, ignoriert das Gerät den Report."""
    report = bytearray(REPORT_LENGTH)
    report[1] = transaction_id
    report[5] = len(args)
    report[6] = command_class
    report[7] = command_id
    report[8:8 + len(args)] = bytes(args)
    checksum = 0
    for byte in report[2:88]:
        checksum ^= byte
    report[88] = checksum
    return report


def send_feature(fd, report, delay=0.01):
    # Das erste Byte ist immer die Report-ID. Nutzt das Gerät keine IDs, gehört trotzdem eine 0
    # davor; fehlt sie, verschiebt sich alles um ein Byte.
    buffer = bytearray([0x00]) + report
    fcntl.ioctl(fd, hidiocsfeature(len(buffer)), buffer)
    # Die Firmware braucht kurz zum Verarbeiten. Ohne Pause gehen Reports verloren (einzelne
    # Zeilen bleiben dunkel). Für Animationen reichen 2 ms, sicher sind 10 ms.
    time.sleep(delay)


def set_frame(fd, colors, delay=0.01):
    """colors[row][col] = (r, g, b). Eine Zeile pro Report, danach "eigenes Bild anzeigen"."""
    for row in range(ROWS):
        rgb = [channel for color in colors[row] for channel in color]
        send_feature(fd, build_report(0x0F, 0x03, [0x00, 0x00, row, 0, COLS - 1] + rgb), delay)
    send_feature(fd, build_report(0x0F, 0x02, [0x00, 0x00, 0x08] + [0x00] * 9), delay)


# --- Effekt: weiche Welle über die Spalten --------------------------------------------------

WAVE_COLORS = [(110, 190, 255), (255, 105, 180), (150, 60, 230)]


def wave_color(position):
    """position in [0, 1): Verlauf durch alle Farben und zurück zur ersten."""
    position = (position % 1.0) * len(WAVE_COLORS)
    index = int(position)
    mix = position - index
    start, end = WAVE_COLORS[index], WAVE_COLORS[(index + 1) % len(WAVE_COLORS)]
    return tuple(int(a + (b - a) * mix) for a, b in zip(start, end))


def wave_frame(shift, width=1.5):
    return [[wave_color(col / (COLS * width) - shift) for col in range(COLS)] for _ in range(ROWS)]


# --- Tasten lesen für "gedrückte Taste leuchtet": mit Ausweichweg ----------------------------

class KeyCodeSocket:
    """Normalerweise liest man die Tastendrücke per evdev vom Gerät (lesen dürfen mehrere
    Programme gleichzeitig). Greift aber ein anderes Programm die Tastatur exklusiv
    (EVIOCGRAB, siehe evdev-geraete-exklusiv-greifen), kommt dort nichts mehr an. Ausweg:
    Das greifende Programm schickt die Tastencodes als Datagramm an diesen Unix-Socket.
    Der Socket hängt im selben `select` wie die evdev-Geräte."""

    def __init__(self, path):
        self.path = path
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        try:
            os.unlink(path)           # Rest eines abgestürzten Vorgängers, sonst scheitert bind
        except FileNotFoundError:
            pass
        self.sock.bind(path)
        self.inode = os.stat(path).st_ino

    def fileno(self):                 # damit select das Objekt direkt annimmt
        return self.sock.fileno()

    def read_code(self):
        try:
            return int(self.sock.recv(16))
        except (OSError, ValueError):
            return None

    def close(self):
        self.sock.close()
        try:
            # Nur die EIGENE Datei löschen: Eine neu gestartete Instanz hat unter demselben
            # Pfad vielleicht schon ihren Socket gebunden.
            if os.stat(self.path).st_ino == self.inode:
                os.unlink(self.path)
        except FileNotFoundError:
            pass


def send_key_code(path, code):
    """Gegenstück im greifenden Programm. Läuft kein Empfänger, passiert nichts."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
            sock.sendto(str(code).encode(), path)
    except OSError:
        pass


# --- Programm -------------------------------------------------------------------------------

def main(hex_color):
    try:
        if len(hex_color) != 6:
            raise ValueError
        color = tuple(bytes.fromhex(hex_color))
    except ValueError:
        sys.exit("Farbe als RRGGBB angeben")
    device = find_hidraw()
    if device is None:
        sys.exit("Tastatur nicht gefunden (VENDOR_ID/PRODUCT_ID/CONTROL_INTERFACE anpassen)")
    fd = os.open(device, os.O_RDWR)
    try:
        set_frame(fd, [[color] * COLS for _ in range(ROWS)])
        # Animation wäre: while True: set_frame(fd, wave_frame(time.time() * 0.25), delay=0.002); time.sleep(0.03)
    finally:
        os.close(fd)


def selftest():
    # ioctl-Nummer gegen den bekannten Wert von HIDIOCSFEATURE(9) aus <linux/hidraw.h>
    assert hidiocsfeature(9) == 0xC0094806
    assert hidiocsfeature(91) == 0xC05B4806

    with tempfile.TemporaryDirectory() as root:
        def node(name, hid_id, phys):
            os.makedirs(f"{root}/{name}/device")
            with open(f"{root}/{name}/device/uevent", "w") as handle:
                handle.write(f"DRIVER=hid-generic\nHID_ID={hid_id}\nHID_NAME=Acme Board\nHID_PHYS={phys}\n")

        node("hidraw0", "0003:0000046D:0000C077", "usb-0000:00:14.0-2/input0")      # fremde Maus
        node("hidraw1", "0003:00001234:0000ABCD", "usb-0000:00:14.0-1/input0")      # Tasten
        node("hidraw2", "0003:00001234:0000ABCD", "usb-0000:00:14.0-1/input1")      # Medientasten
        node("hidraw3", "0003:00001234:0000ABCD", "usb-0000:00:14.0-1/input2")      # Steuerung
        assert find_hidraw(sys_root=root) == "/dev/hidraw3"
        assert find_hidraw(product="0000FFFF", sys_root=root) is None

        # Report: Länge, Kopf, Prüfsumme
        report = build_report(0x0F, 0x03, [0, 0, 2, 0, COLS - 1, 255, 0, 128])
        assert len(report) == REPORT_LENGTH and report[1] == 0x1F and report[5] == 8
        assert report[88] == 8 ^ 0x0F ^ 0x03 ^ 2 ^ (COLS - 1) ^ 255 ^ 128

        # Welle: Start- und Endfarbe gleich, Mitte zwischen zwei Farben gemischt
        assert wave_color(0.0) == wave_color(1.0) == WAVE_COLORS[0]
        assert wave_color(1 / 6) == (182, 147, 217)
        frame = wave_frame(0.0)
        assert len(frame) == ROWS and len(frame[0]) == COLS

        # Ausweichweg: Code kommt über den Socket an; alte Instanz löscht den neuen Socket nicht
        path = f"{root}/keys.sock"
        first = KeyCodeSocket(path)
        send_key_code(path, 30)
        ready, _, _ = select.select([first], [], [], 1.0)
        assert ready == [first] and first.read_code() == 30
        second = KeyCodeSocket(path)   # Neustart, während die alte Instanz noch aufräumt
        first.close()
        assert os.path.exists(path)
        second.close()
        assert not os.path.exists(path)
        send_key_code(path, 30)        # kein Empfänger: kein Fehler
    print("Selbsttest ok")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Aufruf: tastatur-leds-hidraw.py --selftest | RRGGBB")
    if sys.argv[1] == "--selftest":
        selftest()
    else:
        main(sys.argv[1])
