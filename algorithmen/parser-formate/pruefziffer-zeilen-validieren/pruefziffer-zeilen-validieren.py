"""
Datensätze aus Textdatei lesen und per Prüfziffer aussortieren

Wozu:      Eine Datei enthält pro Zeile einen Datensatz, dessen letzte Stelle eine Prüfziffer
           ist. Beschädigte oder vertippte Zeilen sollen erkannt und getrennt gesammelt werden,
           bevor mit den gültigen gerechnet wird.
           Format hier: Seriennummer;z1;z2;z3;z4;z5;z6;Prüfziffer   (Lottoschein mit 6 Zahlen)
Ablauf:    1. Datei zeilenweise lesen (Datei wird sicher wieder geschlossen).
           2. Je Zeile die Prüfsumme über alles vor der letzten Stelle bilden und vergleichen.
           3. Gültige Zeilen in Objekte umwandeln, ungültige mit Seriennummer merken.
           4. Gültige auswerten (hier: Anzahl Scheine mit 3, 4, 5, 6 Richtigen).
Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (transferTxtToArray, validate, getTip), dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 pruefziffer-zeilen-validieren.py
Geprüft:   ja, am 2026-11-15 mit python3 pruefziffer-zeilen-validieren.py
"""
import os
import tempfile
from collections import Counter
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Ticket:
    serial: str
    numbers: tuple[int, ...]


def check_digit(payload: str) -> int:
    """Summe der ZEICHENCODES modulo 10, nicht der Ziffernwerte. Die Trennzeichen ';' (Code 59)
    zählen mit. Wer hier int(c) rechnet, bekommt andere Ergebnisse als das Programm, das die
    Datei erzeugt hat. Beide Seiten müssen dieselbe Regel verwenden."""
    return sum(ord(c) for c in payload) % 10


def is_valid(line: str) -> bool:
    # isascii dazu, weil isdigit() auch Ziffern anderer Schriften annimmt (z. B. "٣").
    return len(line) >= 2 and line[-1].isascii() and line[-1].isdigit() \
        and check_digit(line[:-1]) == int(line[-1])


def to_ticket(fields: list[str]) -> Ticket | None:
    """Eine Zeile kann eine passende Prüfziffer haben und trotzdem unbrauchbar sein."""
    if len(fields) != 8:
        return None
    try:
        return Ticket(fields[0], tuple(int(f) for f in fields[1:7]))
    except ValueError:
        return None


def read_tickets(path: Path) -> tuple[list[Ticket], list[str]]:
    """Liefert (gültige Scheine, Seriennummern der ungültigen Zeilen)."""
    valid: list[Ticket] = []
    invalid_serials: list[str] = []
    # "with" schließt die Datei auch bei einer Ausnahme. encoding immer angeben, sonst hängt
    # das Ergebnis von der Systemeinstellung ab.
    with open(path, encoding="utf-8") as file:
        for raw in file:  # zeilenweise, ohne die ganze Datei in den Speicher zu laden
            line = raw.strip()
            if not line:
                continue
            # split statt fester Positionen (line[:5]): die Seriennummer darf beliebig lang sein.
            fields = line.split(";")
            ticket = to_ticket(fields) if is_valid(line) else None
            # Zwei Listen füllen statt aus einer Liste zu löschen, über die gerade iteriert wird
            # (dabei würden Elemente übersprungen).
            if ticket:
                valid.append(ticket)
            else:
                invalid_serials.append(fields[0])
    return valid, invalid_serials


def count_hits(tickets: list[Ticket], draw: set[int]) -> Counter[int]:
    """Counter[n] = Anzahl Scheine mit genau n Richtigen."""
    return Counter(len(draw & set(t.numbers)) for t in tickets)


if __name__ == "__main__":
    def with_check_digit(payload: str) -> str:
        return payload + str(check_digit(payload))

    wrong = (check_digit("100003;6;7;11;27;37;41;") + 1) % 10
    lines = [
        with_check_digit("100001;1;3;13;14;18;44;"),  # 6 Richtige
        with_check_digit("100002;1;3;13;20;30;40;"),  # 3 Richtige
        f"100003;6;7;11;27;37;41;{wrong}",            # falsche Prüfziffer
        with_check_digit("100004;2;4;6;8;10;12;"),    # 0 Richtige
        "",
        with_check_digit("100005;1;3;13;14;"),        # Prüfziffer stimmt, aber Zahlen fehlen
        with_check_digit("100006;1;3;13;14;18;45;"),  # 5 Richtige
    ]
    # Vorgerechnet: Summe der Zeichencodes von "1;" ist 49 + 59 = 108, also Prüfziffer 8.
    assert check_digit("1;") == 8

    handle, name = tempfile.mkstemp(suffix=".txt")
    os.close(handle)
    path = Path(name)
    try:
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        valid, invalid_serials = read_tickets(path)
    finally:
        path.unlink()

    assert len(valid) == 4
    assert invalid_serials == ["100003", "100005"]
    hits = count_hits(valid, {1, 3, 13, 14, 18, 44})
    assert hits == {6: 1, 3: 1, 0: 1, 5: 1}

    print(f"gültig: {len(valid)}, ungültig: {invalid_serials}")
    print(", ".join(f"{n}er: {hits[n]}" for n in (3, 4, 5, 6)))
    print("ok")
