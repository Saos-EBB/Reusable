"""
Preis rückwärts rechnen: Wunschbetrag rein, Verkaufspreis raus (nach Zahlungsgebühr und MwSt), dazu der
effektive Stundenlohn
Wozu:      Kosten und Wunsch-Stundenlohn sind bekannt; gesucht ist der Bruttopreis, bei dem nach MwSt und
           Zahlungsgebühr (Prozent plus Fixbetrag) genau das übrig bleibt. Umgekehrt: Was bleibt bei einem
           festen Preis pro Stunde?
Ablauf:    1. Netto-Wunsch = (Material + Arbeitszeit * Stundenlohn + Verpackung) * (1 + Aufschlag).
           2. Vom Preis p bleibt p / (1 + v) - (p * g + fix); nach p aufgelöst:
              p = (Netto + fix) / (1 / (1 + v) - g), dann auf den Rundungsschritt aufrunden.
           3. Aufschlüsselung eines festen Preises bis zum effektiven Stundenlohn.
           Alles in Cent.
Herkunft:  myWebLib: skeletons/s3-shop/frontend/lib/price-calc.ts (TypeScript, hier nach Python übertragen;
           Vorschlagsformel exakt umgekehrt statt MwSt vor der Gebühr)
Braucht:   nichts (Python 3.11+)
Starten:   python3 preis-rueckwaerts-gebuehr-und-mwst.py
Geprüft:   ja, am 2026-12-02 mit python3 preis-rueckwaerts-gebuehr-und-mwst.py (Python 3.14); Ausgabe gleich
           der TypeScript-Fassung

Gebührensätze sind Beispielwerte: den eigenen Vertrag eintragen. Kleinunternehmer ohne MwSt: vat_pct = 0.
"""
import math
from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Fee:
    pct: float
    fixed_cents: int


@dataclass(frozen=True)
class PriceInput:
    material_cents: int
    minutes: int
    hourly_cents: int
    packaging_cents: int
    margin_pct: float


def js_round(x: float) -> int:
    """Wie Math.round in JS (halb nach oben); Pythons round() rundet halb auf gerade."""
    return math.floor(x + 0.5)


def labor_cents(c: PriceInput) -> int:
    return js_round(c.minutes / 60 * c.hourly_cents)


def target_net_cents(c: PriceInput) -> float:
    return (c.material_cents + labor_cents(c) + c.packaging_cents) * (1 + c.margin_pct / 100)


def kept_cents(price: float, vat_pct: float, fee: Fee) -> float:
    return price / (1 + vat_pct / 100) - (price * fee.pct / 100 + fee.fixed_cents)


def suggest_price(c: PriceInput, vat_pct: float, fee: Fee, step_cents: int = 100) -> int:
    keep_share = 1 / (1 + vat_pct / 100) - fee.pct / 100
    if not keep_share > 0:
        raise ValueError("Gebühr und MwSt fressen den ganzen Preis")
    exact = (target_net_cents(c) + fee.fixed_cents) / keep_share
    return math.ceil(exact / step_cents - 1e-9) * step_cents


def breakdown(c: PriceInput, price_cents: int, vat_pct: float, fee: Fee) -> dict:
    fees = js_round(price_cents * fee.pct / 100 + fee.fixed_cents)
    vat = js_round(price_cents - price_cents / (1 + vat_pct / 100))
    for_work = price_cents - fees - vat - c.material_cents - c.packaging_cents
    planned = labor_cents(c)
    return dict(fees=fees, vat=vat, material=c.material_cents, packaging=c.packaging_cents,
                labor=max(0, min(planned, for_work)), reserve=max(0, for_work - planned),
                effective_hourly_cents=js_round(for_work / (c.minutes / 60)) if c.minutes > 0 else None)


def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


def euro(cents: float) -> str:
    return f"{cents / 100:.2f}".replace(".", ",") + " €"


if __name__ == "__main__":
    FEE = Fee(1.5, 25)  # Beispielwert
    item = PriceInput(material_cents=840, minutes=75, hourly_cents=1800, packaging_cents=150, margin_pct=10)
    VAT = 19

    net = target_net_cents(item)
    price = suggest_price(item, VAT, FEE)
    print(f"Netto-Wunsch {euro(net)} -> Preis {euro(price)} (bleibt {euro(kept_cents(price, VAT, FEE))})")
    check(kept_cents(price, VAT, FEE) >= net, "beim Vorschlag bleibt mindestens der Wunsch")
    check(kept_cents(price - 100, VAT, FEE) < net, "ein Euro weniger reicht nicht (kleinster Preis)")
    exact = suggest_price(item, VAT, FEE, 1)
    check(abs(kept_cents(exact, VAT, FEE) - net) < 1, "auf den Cent genau umgekehrt")

    naive = (net * (1 + VAT / 100) + FEE.fixed_cents) / (1 - FEE.pct / 100)
    print(f"ohne Rundung: exakt {euro(exact)}, Quell-Formel {euro(js_round(naive))} (bleibt {euro(kept_cents(naive, VAT, FEE))})")
    check(kept_cents(naive, VAT, FEE) < net, "Quell-Formel liegt knapp darunter")

    for p in (price, 3500, 2500):
        b = breakdown(item, p, VAT, FEE)
        print(f"{euro(p)}: Gebühr {euro(b['fees'])}, MwSt {euro(b['vat'])}, Arbeit {euro(b['labor'])}, "
              f"Rücklage {euro(b['reserve'])}, Stundenlohn {euro(b['effective_hourly_cents'])}")
    check(breakdown(item, price, VAT, FEE)["effective_hourly_cents"] >= item.hourly_cents, "beim Vorschlag mindestens der Wunsch-Stundenlohn")
    check(breakdown(item, 2500, VAT, FEE)["effective_hourly_cents"] < item.hourly_cents, "zu billig: weniger pro Stunde")
    check(breakdown(replace(item, minutes=0), 2500, VAT, FEE)["effective_hourly_cents"] is None, "ohne Arbeitszeit kein Stundenlohn")
    check(suggest_price(replace(item, minutes=0, material_cents=0, packaging_cents=0), 0, Fee(0, 0)) == 0, "nichts kostet nichts")
    print("ok")
