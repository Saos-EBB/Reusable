"""
Beträge centgenau verteilen (Methode des größten Rests) (Python-Fassung)

Wozu:      Einen Geldbetrag proportional aufteilen (Versandkosten auf Steuersätze, Rabatt auf Positionen),
           ohne dass durch Runden ein Cent fehlt oder zu viel ist.
Ablauf:    1. Jeden Anteil ganzzahlig ABRUNDEN: total * gewicht // summe.
           2. Rest = total minus Summe der abgerundeten Anteile.
           3. Die Rest-Cents einzeln an die Teile mit dem größten Divisionsrest geben; bei Gleichstand
              gewinnt der kleinere Index.
           4. Darauf aufbauend: MwSt aus Brutto herausrechnen, Netto als Differenz.
Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.ts (TypeScript-Original)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 cent-verteilung-groesster-rest.py
Geprüft:   ja, am 2026-11-15 mit python3 cent-verteilung-groesster-rest.py
"""
import random


def distribute(total: int, weights: list[int]) -> list[int]:
    """Verteilt total (ganze Cents) proportional zu weights; die Summe des Ergebnisses ist exakt total."""
    if total < 0 or any(w < 0 for w in weights):
        raise ValueError("Betrag und Gewichte müssen >= 0 sein")
    if not weights:
        if total:
            raise ValueError("Betrag ohne Empfänger")  # sonst ginge er still verloren
        return []
    weight_sum = sum(weights)
    if weight_sum == 0:
        # Alle Gewichte 0: nicht durch 0 teilen, alles dem ersten Teil geben.
        return [total] + [0] * (len(weights) - 1)

    # divmod liefert Quotient und Rest in einem Schritt, alles ganzzahlig und damit exakt.
    # Python-Ganzzahlen laufen nicht über, total * w darf beliebig groß werden.
    parts, remainders = map(list, zip(*(divmod(total * w, weight_sum) for w in weights)))
    rest = total - sum(parts)
    # Größter Rest zuerst, bei Gleichstand der kleinere Index (Tupel-Schlüssel macht es eindeutig).
    order = sorted(range(len(weights)), key=lambda i: (-remainders[i], i))
    for i in order[:rest]:
        parts[i] += 1
    return parts


def vat_of(gross_cents: int, rate_percent: int) -> int:
    """MwSt-Anteil im Bruttobetrag: brutto * satz / (100 + satz), kaufmännisch gerundet."""
    divisor = 100 + rate_percent
    # NICHT round(): Python rundet .5 zur geraden Zahl (round(0.5) == 0, round(2.5) == 2).
    # Ganzzahlig "halb aufrunden": (2 * zähler + nenner) // (2 * nenner).
    return (2 * gross_cents * rate_percent + divisor) // (2 * divisor)


def vat_breakdown(lines: list[tuple[int, int]], shipping_cents: int) -> list[dict[str, int]]:
    """lines = [(brutto_cent, steuersatz)]. Versand teilt sich im Verhältnis der Warenwerte auf die Sätze auf."""
    gross_by_rate: dict[int, int] = {}
    for gross, rate in lines:
        gross_by_rate[rate] = gross_by_rate.get(rate, 0) + gross
    rates = sorted(gross_by_rate, reverse=True)
    shipping = distribute(shipping_cents, [gross_by_rate[r] for r in rates])

    rows = []
    for rate, share in zip(rates, shipping):
        gross = gross_by_rate[rate] + share
        vat = vat_of(gross, rate)
        # Netto NIE getrennt runden, sondern als Differenz bilden: nur so gilt netto + mwst = brutto.
        rows.append({"rate": rate, "gross": gross, "net": gross - vat, "vat": vat})
    return rows


if __name__ == "__main__":
    assert distribute(100, [1, 1, 1]) == [34, 33, 33]
    assert distribute(10, [1, 1, 1, 1]) == [3, 3, 2, 2]  # Gleichstand: kleinere Indizes zuerst
    assert distribute(490, [1000, 0]) == [490, 0]
    assert distribute(7, [0, 0]) == [7, 0]
    assert distribute(0, [1, 2]) == [0, 0]
    assert [round(100 * w / 3) for w in (1, 1, 1)] == [33, 33, 33]  # naiv gerundet fehlt ein Cent

    rng = random.Random(12345)  # fester Seed: der Test ist wiederholbar
    for _ in range(2000):
        weights = [rng.randrange(5000) for _ in range(rng.randint(1, 6))]
        total = rng.randrange(100_000)
        parts = distribute(total, weights)
        assert sum(parts) == total and min(parts) >= 0

    assert vat_of(1190, 19) == 190
    assert vat_of(1, 100) == 1 and round(0.5) == 0  # 0,5 Cent: kaufmännisch 1, round() sagt 0
    rows = vat_breakdown([(1000, 19), (500, 7)], 490)
    assert rows == [
        {"rate": 19, "gross": 1327, "net": 1115, "vat": 212},  # 1000 + 327 Versandanteil
        {"rate": 7, "gross": 663, "net": 620, "vat": 43},      #  500 + 163 Versandanteil
    ]
    assert sum(r["gross"] for r in rows) == 1990
    print("ok")
