"""
Statuseffekte: Aussetzen, Aufheben, Selbsttreffer, Schaden am Rundenende

Wozu:      Brand, Gift, Schlaf, Lähmung, Verwirrung, Einfrieren und Zurückschrecken folgen alle demselben Schema.
           Statt eines switch mit fest verdrahteten Zahlen beschreibt eine Tabelle jeden Effekt, und drei kleine
           Funktionen wenden sie an.
Ablauf:    1. Auslösen (try_apply): nur wenn das Ziel noch keinen Status hat und der Wurf gelingt.
           2. Vor dem eigenen Zug (before_turn): erst Chance auf Aufheben, dann Chance auf Aussetzen,
              dann Chance auf Selbsttreffer. Ergebnis: ACT, SKIP oder SELF_HIT.
           3. Am Rundenende (end_of_round): Dauerschaden als Bruchteil der Maximal-KP, Dauer herunterzählen,
              bei 0 aufheben.
           4. Zurückschrecken ist ein Status mit Dauer 1, der nur wirkt, wenn das Ziel in dieser Runde noch nicht dran war.
Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java (turn, applyEnd, StatusHit), src/Persistierung/Effect.java,
           src/Logik/DmgCalc.java (burn, poison) (dort Java)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 statuseffekte-im-kampf.py
Geprüft:   ja, am 2026-11-16 mit python3 statuseffekte-im-kampf.py

Gegenüber dem Original bewusst anders: alle Wahrscheinlichkeiten stehen in der Tabelle (dort nur die Chance fürs
Auslösen, der Rest als nackte Zahlen im switch), die Dauer wird wirklich heruntergezählt (dort nie gelesen), und
die Verwirrung prüft den Status nach dem Aufheben (sonst trifft sich ein gerade Geheilter noch selbst).
Wie ein Zug und eine Runde drumherum aussehen, steht im Eintrag rundenbasiertes-kampfsystem.
"""
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum, auto

# Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1.
Dice = Callable[[int], int]


class Effect(Enum):
    """Ein Effekt als Daten. Alle Chancen in Prozent, 0 = kommt nicht vor.

    damage_divisor: Schaden am Rundenende = max_hp // damage_divisor. max_rounds: 0 = hält, bis er aufgehoben wird.
    """

    #            auslösen aufheben aussetzen selbsttreffer schaden dauer
    NONE =      (0,       0,       0,        0,            0,      0)
    BURN =      (30,      0,       0,        0,            16,     0)
    POISON =    (60,      0,       0,        0,            8,      0)
    FREEZE =    (20,      20,      100,      0,            0,      0)
    SLEEP =     (50,      50,      100,      0,            0,      3)
    PARALYZE =  (25,      0,       25,       0,            0,      0)
    CONFUSION = (50,      30,      0,        50,           0,      5)
    FLINCH =    (100,     0,       100,      0,            0,      1)

    # Achtung: Enum-Mitglieder mit gleichem Wert sind in Python Aliase desselben Mitglieds. Zwei Effekte mit
    # identischen Zahlen würden zu einem verschmelzen; dann eine laufende Nummer als erstes Feld ergänzen.
    def __init__(self, apply_chance: int, cure_chance: int, skip_chance: int, self_hit_chance: int,
                 damage_divisor: int, max_rounds: int) -> None:
        self.apply_chance = apply_chance
        self.cure_chance = cure_chance
        self.skip_chance = skip_chance
        self.self_hit_chance = self_hit_chance
        self.damage_divisor = damage_divisor
        self.max_rounds = max_rounds


class Outcome(Enum):
    ACT = auto()
    SKIP = auto()
    SELF_HIT = auto()


@dataclass
class Combatant:
    name: str
    max_hp: int = 80
    hp: int = 80
    status: Effect = Effect.NONE
    rounds_left: int = 0            # nur von Bedeutung, wenn der Effekt eine Dauer hat
    acted_this_round: bool = False  # für das Zurückschrecken


def chance(percent: int, dice: Dice) -> bool:
    """Wurf 0..99, Treffer wenn kleiner als die Prozentzahl.

    0 und 100 würfeln gar nicht erst: das spart Würfe und macht "nie" und "immer" unabhängig von der Zufallsquelle.
    """
    if percent <= 0:
        return False
    if percent >= 100:
        return True
    return dice(100) < percent


def cure(c: Combatant) -> None:
    c.status = Effect.NONE
    c.rounds_left = 0


def try_apply(target: Combatant, effect: Effect, dice: Dice) -> bool:
    """Status auslösen. Ein vorhandener Status wird nie überschrieben."""
    if effect is Effect.NONE or target.status is not Effect.NONE:
        return False
    # Zurückschrecken heißt "du verlierst deinen Zug in dieser Runde". Wer schon dran war, hat keinen mehr.
    if effect is Effect.FLINCH and target.acted_this_round:
        return False
    if not chance(effect.apply_chance, dice):
        return False
    target.status = effect
    target.rounds_left = effect.max_rounds
    return True


def before_turn(c: Combatant, dice: Dice) -> Outcome:
    """Vor dem eigenen Zug aufrufen. Sagt, ob der Kämpfer handeln darf, aussetzt oder sich selbst trifft."""
    c.acted_this_round = True  # auch ein ausgesetzter Zug ist verbraucht
    if chance(c.status.cure_chance, dice):
        cure(c)
    # Ab hier c.status frisch lesen: nach dem Aufheben ist er NONE und alle Chancen sind 0.
    if chance(c.status.skip_chance, dice):
        return Outcome.SKIP
    if chance(c.status.self_hit_chance, dice):
        return Outcome.SELF_HIT
    return Outcome.ACT


def end_of_round(c: Combatant) -> int:
    """Am Rundenende für jeden Kämpfer aufrufen. Gibt den Dauerschaden zurück."""
    dmg = 0
    if c.status.damage_divisor > 0:
        dmg = max(1, c.max_hp // c.status.damage_divisor)  # vom MAXIMUM, nicht von den aktuellen KP
        c.hp = max(0, c.hp - dmg)
    if c.status.max_rounds > 0:  # Dauer herunterzählen
        c.rounds_left -= 1
        if c.rounds_left <= 0:
            cure(c)
    c.acted_this_round = False
    return dmg


# ---- Demo ----------------------------------------------------------------------------------------------------------

class Scripted:
    """Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet."""

    def __init__(self, *rolls: int) -> None:
        self.rolls = list(rolls)

    def __call__(self, n: int) -> int:
        if not self.rolls:
            raise AssertionError("mehr Würfe verlangt als geplant")
        return self.rolls.pop(0)

    @property
    def used(self) -> bool:
        return not self.rolls


def with_status(effect: Effect) -> Combatant:
    return Combatant("Test", status=effect, rounds_left=effect.max_rounds)


def main() -> None:
    none = Scripted()  # wirft, sobald doch gewürfelt wird

    # Auslösen: Wurf muss unter der Chance liegen, ein vorhandener Status bleibt.
    c = Combatant("Test")
    assert not try_apply(c, Effect.BURN, Scripted(30))
    assert try_apply(c, Effect.BURN, Scripted(29)) and c.status is Effect.BURN
    assert not try_apply(c, Effect.POISON, none) and c.status is Effect.BURN  # prallt ab, ohne Wurf

    # Dauerschaden vom Maximum, nie unter 0.
    assert end_of_round(c) == 5 and c.hp == 75  # Brand: 80 / 16
    poisoned = with_status(Effect.POISON)
    poisoned.hp = 4
    assert end_of_round(poisoned) == 10 and poisoned.hp == 0  # Gift: 80 / 8, bei 0 gekappt

    # Einfrieren: 20 % Auftauen, sonst sicher aussetzen (kein zweiter Wurf).
    c = with_status(Effect.FREEZE)
    d = Scripted(20)
    assert before_turn(c, d) is Outcome.SKIP and d.used and c.status is Effect.FREEZE
    assert before_turn(c, Scripted(19)) is Outcome.ACT and c.status is Effect.NONE

    # Lähmung: hebt sich nie auf, lässt in 25 % der Züge aussetzen.
    c = with_status(Effect.PARALYZE)
    assert before_turn(c, Scripted(24)) is Outcome.SKIP
    assert before_turn(c, Scripted(25)) is Outcome.ACT and c.status is Effect.PARALYZE

    # Verwirrung: erst Aufheben (30 %), dann Selbsttreffer (50 %).
    c = with_status(Effect.CONFUSION)
    assert before_turn(c, Scripted(30, 49)) is Outcome.SELF_HIT
    assert before_turn(c, Scripted(30, 50)) is Outcome.ACT and c.status is Effect.CONFUSION
    d = Scripted(29)
    assert before_turn(c, d) is Outcome.ACT and d.used and c.status is Effect.NONE  # geheilt: kein zweiter Wurf

    # Schlaf mit Dauer 3: auch wer nie aufwacht (Wurf 99), ist nach drei Rundenenden wach.
    c = Combatant("Sleeper")
    assert try_apply(c, Effect.SLEEP, Scripted(0)) and c.rounds_left == 3
    for _ in range(3):
        assert before_turn(c, Scripted(99)) is Outcome.SKIP
        end_of_round(c)
    assert c.status is Effect.NONE and before_turn(c, none) is Outcome.ACT
    end_of_round(c)

    # Zurückschrecken: wirkt nur auf den, der noch nicht dran war, und nur in dieser Runde.
    fast, slow = Combatant("Fast"), Combatant("Slow")
    assert before_turn(fast, none) is Outcome.ACT
    assert try_apply(slow, Effect.FLINCH, none)       # war noch nicht dran: schreckt zurück
    assert before_turn(slow, none) is Outcome.SKIP
    assert not try_apply(fast, Effect.FLINCH, none)   # war schon dran: kein Zurückschrecken
    end_of_round(fast)
    end_of_round(slow)
    assert slow.status is Effect.NONE and before_turn(slow, none) is Outcome.ACT

    assert len(Effect) == 8  # keine zwei Effekte sind zu Aliasen verschmolzen
    print("OK: Statuseffekte")


if __name__ == "__main__":
    main()
