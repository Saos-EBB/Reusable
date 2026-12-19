"""
Rundenbasierter Kampf: Zugreihenfolge, Treffer, Schaden

Wozu:      Zwei Kämpfer wählen pro Runde je eine Attacke. Die Regeln (wer zuerst, trifft es, wie viel Schaden,
           was passiert am Rundenende) stehen an einer Stelle und sind ohne Zufall testbar.
Ablauf:    1. Reihenfolge: der Schnellere zuerst, bei Gleichstand der Spieler.
           2. Ein Zug in festen Schritten: Status prüfen (zurückgeschreckt = aussetzen), Trefferwurf, Schaden
              berechnen (physisch oder speziell), Volltreffer/Mehrfachtreffer, Schaden abziehen, Status auslösen.
           3. Der Zweite greift nur an, wenn er noch lebt.
           4. Ist jemand besiegt, endet die Runde sofort.
           5. Sonst Rundenende: Dauerschaden (Brand), Zurückschrecken löschen.
Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java, src/Logik/DmgCalc.java, src/Persistierung/Effect.java (dort Java)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 rundenbasiertes-kampfsystem.py
Geprüft:   ja, am 2026-11-16 mit python3 rundenbasiertes-kampfsystem.py

Gegenüber dem Original bewusst anders: jeder Kämpfer trägt seinen Status selbst (kein "ist es der Spieler?"-Flag
mit doppelten Zweigen), besiegt heißt hp <= 0 (das Original prüfte < 0 und übersah genau 0), der Zufall kommt
von außen. Der volle Satz Statuseffekte steht im Eintrag statuseffekte-im-kampf.
"""
import random
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum, auto


class Status(Enum):
    NONE = auto()
    BURN = auto()
    FLINCH = auto()


class Extra(Enum):
    NONE = auto()
    CRIT = auto()
    MULTI_HIT = auto()


# Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1.
Dice = Callable[[int], int]

CRIT_CHANCE, MULTI_CHANCE = 33, 75


@dataclass(frozen=True)
class Move:
    name: str
    power: int
    accuracy: int
    special: bool = False
    extra: Extra = Extra.NONE
    inflicts: Status = Status.NONE
    inflict_chance: int = 0


@dataclass
class Fighter:
    name: str
    max_hp: int
    atk: int
    defense: int
    sp_atk: int
    sp_def: int
    speed: int
    hp: int = -1
    status: Status = Status.NONE

    def __post_init__(self) -> None:
        if self.hp < 0:
            self.hp = self.max_hp

    @property
    def fainted(self) -> bool:
        return self.hp <= 0  # <= und nicht <: genau 0 ist auch besiegt


def chance(percent: int, dice: Dice) -> bool:
    """Wahrscheinlichkeit immer in dieser Form: Wurf 0..99, Treffer wenn kleiner als die Prozentzahl."""
    return dice(100) < percent


def damage(att: Fighter, move: Move, target: Fighter) -> int:
    """Schaden = Stärke * (Angriff / Verteidigung) / Teiler, abgerundet, mindestens 1."""
    # `/` ist in Python immer Kommazahl-Division. Wer hier `//` schreibt, bekommt für jeden Angreifer,
    # der schwächer ist als die Verteidigung, das Verhältnis 0.
    ratio = att.sp_atk / target.sp_def if move.special else att.atk / target.defense
    return max(1, int(move.power * ratio / (10 if move.special else 15)))  # mindestens 1, sonst endet ein Kampf nie


def take_turn(att: Fighter, move: Move, target: Fighter, dice: Dice, log: list[str]) -> None:
    """Ein Zug. Die Reihenfolge der Schritte ist die Regel; sie zu vertauschen ändert das Spiel."""
    # 1. Status: wer zurückgeschreckt ist, setzt aus.
    if att.status is Status.FLINCH:
        log.append(f"{att.name} flinched")
        return
    # 2. Trefferwurf.
    if not chance(move.accuracy, dice):
        log.append(f"{att.name} missed")
        return
    # 3. Grundschaden.
    dmg = damage(att, move, target)
    # 4. Volltreffer oder Mehrfachtreffer, je nach Attacke.
    if move.extra is Extra.CRIT and chance(CRIT_CHANCE, dice):
        dmg *= 2
    if move.extra is Extra.MULTI_HIT and chance(MULTI_CHANCE, dice):
        dmg *= 2 + dice(4)  # 2 bis 5 Treffer
    # 5. Schaden abziehen. Bei 0 kappen, damit Anzeigen nie negative KP zeigen.
    target.hp = max(0, target.hp - dmg)
    log.append(f"{att.name} uses {move.name}: {dmg}")
    # 6. Status auslösen: nur bei einem lebenden Ziel, das noch keinen Status hat.
    if target.fainted or move.inflicts is Status.NONE or target.status is not Status.NONE:
        return
    if chance(move.inflict_chance, dice):
        target.status = move.inflicts


def play_round(player: Fighter, player_move: Move, enemy: Fighter, enemy_move: Move,
               dice: Dice, log: list[str]) -> Fighter | None:
    """Eine Runde. Gibt den Sieger zurück oder None, wenn beide noch stehen."""
    # >= : bei gleichem Tempo ist der Spieler zuerst dran. Das ist eine Entscheidung, kein Versehen.
    if player.speed >= enemy.speed:
        first, first_move, second, second_move = player, player_move, enemy, enemy_move
    else:
        first, first_move, second, second_move = enemy, enemy_move, player, player_move

    take_turn(first, first_move, second, dice, log)
    if not second.fainted:
        take_turn(second, second_move, first, dice, log)
    if second.fainted:
        return first
    if first.fainted:
        return second

    # Rundenende, nur wenn beide noch stehen.
    for f in (first, second):
        if f.status is Status.BURN:
            f.hp = max(0, f.hp - max(1, f.max_hp // 16))
            log.append(f"{f.name} burns")
        # Zurückschrecken gilt genau eine Runde. Ohne dieses Löschen setzt der Kämpfer für immer aus.
        if f.status is Status.FLINCH:
            f.status = Status.NONE
    # Dauerschaden kann ebenfalls besiegen.
    if first.fainted:
        return second
    if second.fainted:
        return first
    return None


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


def main() -> None:
    quick_bite = Move("Quick Bite", 45, 95, inflicts=Status.FLINCH, inflict_chance=100)
    ember = Move("Ember", 40, 100, special=True, inflicts=Status.BURN, inflict_chance=30)
    flurry = Move("Flurry", 15, 90, extra=Extra.MULTI_HIT)
    slam = Move("Slam", 80, 75, extra=Extra.CRIT)
    spark = Fighter("Spark", 60, 60, 30, 50, 40, 90)
    boulder = Fighter("Boulder", 80, 60, 60, 20, 30, 30)
    log: list[str] = []

    # Runde 1: Spark ist schneller, trifft (10 < 95), 3 Schaden, Zurückschrecken sicher. Boulder setzt aus (kein Wurf).
    d = Scripted(10, 0)
    assert play_round(spark, quick_bite, boulder, slam, d, log) is None and d.used
    assert (boulder.hp, spark.hp) == (77, 60)
    assert boulder.status is Status.NONE and "Boulder flinched" in log  # wirkt genau eine Runde

    # Runde 2: Ember (speziell) 40 * 50/30 / 10 = 6, Brand bei Wurf 29 < 30. Slam trifft knapp (74 < 75):
    # 80 * 60/30 / 15 = 10, Volltreffer (32 < 33) verdoppelt. Rundenende: Brand 80/16 = 5.
    d = Scripted(50, 29, 74, 32)
    assert play_round(spark, ember, boulder, slam, d, log) is None and d.used
    assert boulder.hp == 66 and boulder.status is Status.BURN
    assert spark.hp == 40

    # Runde 3: Flurry 1 Schaden mal 5 Treffer (2 + Wurf 3). Slam verfehlt bei Wurf 75 (nicht < 75).
    d = Scripted(0, 10, 3, 75)
    assert play_round(spark, flurry, boulder, slam, d, log) is None and d.used
    assert (boulder.hp, spark.hp) == (56, 40)

    # Genau 0 KP ist besiegt: kein Statuswurf mehr, kein Gegenangriff, kein Rundenende.
    boulder.hp = 3
    d = Scripted(10)
    assert play_round(spark, quick_bite, boulder, slam, d, log) is spark and d.used
    assert boulder.hp == 0 and boulder.fainted

    # Gleiches Tempo: der Spieler (erstes Argument) ist zuerst dran.
    log = []
    play_round(Fighter("A", 50, 50, 50, 50, 50, 40), flurry, Fighter("B", 50, 50, 50, 50, 50, 40), flurry,
               Scripted(0, 99, 0, 99), log)
    assert log[0].startswith("A uses")

    assert damage(Fighter("Weak", 50, 10, 50, 10, 50, 10), slam, Fighter("Wall", 50, 50, 200, 50, 200, 10)) == 1

    # Ganzer Kampf mit echtem Zufall: endet immer, genau einer bleibt stehen.
    p, e = Fighter("Spark", 60, 60, 30, 50, 40, 90), Fighter("Boulder", 80, 60, 60, 20, 30, 30)
    winner, rounds = None, 0
    while winner is None:
        rounds += 1
        winner = play_round(p, random.choice([quick_bite, ember, flurry]), e, random.choice([slam, flurry]),
                            random.randrange, [])
    assert p.fainted != e.fainted and not winner.fainted
    print(f"OK: {winner.name} gewinnt nach {rounds} Runden")


if __name__ == "__main__":
    main()
