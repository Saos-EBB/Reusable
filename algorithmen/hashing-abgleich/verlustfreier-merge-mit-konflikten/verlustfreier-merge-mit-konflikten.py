"""
Zwei Datenstände zusammenführen: nur ergänzen, Konflikte melden statt entscheiden
Wozu:      Ein Bestand (hier: ein Lebenslauf-Profil) bekommt einen zweiten Import, etwa aus einem neueren
           Dokument. Der Import darf nur hinzufügen oder anreichern. Wo beide Seiten etwas Verschiedenes
           behaupten, entscheidet nicht der Code: der bestehende Wert bleibt, der Widerspruch geht als
           Konflikt an die Oberfläche. Falsch geraten stünde sonst eine falsche Angabe im Profil.
Ablauf:    1. Für jeden neuen Eintrag den passenden bestehenden suchen (normalisierter Name, bei Zeiträumen
              zusätzlich Überlappung).
           2. Kein Treffer: anhängen (bei ID-Kollision neue ID vergeben).
           3. Treffer: Feld für Feld zusammenführen. Leer + Wert = Wert. Gleich = bleibt. Verschieden = Konflikt
              melden, bestehender Wert bleibt. Listen werden vereinigt.
           4. Ergebnis: neuer Bestand, Konfliktliste, Zähler. Der alte Bestand wird nicht verändert.
Herkunft:  eigenes Projekt (privat): profile/merge.ts, test/merge.test.ts (TypeScript, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 verlustfreier-merge-mit-konflikten.py
Geprüft:   ja, am 2026-11-15 mit python3 verlustfreier-merge-mit-konflikten.py
"""
import copy
import re
import unicodedata
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import TypeVar


@dataclass(frozen=True)
class Conflict:
    id: str
    label: str  # lesbar, damit die Oberfläche zeigen kann, welcher Eintrag gemeint ist
    field: str
    existing: str
    incoming: str


# ---- Bausteine ----
def normalize_name(value: str) -> str:
    """'ACME GmbH' und 'Acme-GmbH ' sind derselbe Name: klein, ohne Diakritika, nur Buchstaben und Ziffern."""
    decomposed = unicodedata.normalize("NFKD", value.lower())
    return re.sub(r"[^a-z0-9]", "", decomposed)  # entfernt auch die abgetrennten Akzentzeichen


# Kurzformen, die Leute wirklich schreiben. Absichtlich klein gehalten: eine lange Liste fängt an, Dinge
# zusammenzulegen, die sich nur ähnlich sehen.
SKILL_ALIASES = {"js": "javascript", "ts": "typescript", "postgres": "postgresql", "k8s": "kubernetes"}


def normalize_skill(name: str) -> str:
    key = normalize_name(name)
    return SKILL_ALIASES.get(key, key)


def _to_month(point: str, as_end: bool) -> int:
    """Monate seit dem Jahr 0. Damit lassen sich '2021' und '2021-03' vergleichen: ein bloßes Jahr steht als
    Anfang für Januar und als Ende für Dezember."""
    year, _, month = point.partition("-")
    if not month:
        return int(year) * 12 + (11 if as_end else 0)
    return int(year) * 12 + int(month) - 1


def periods_overlap(a_from: str, a_to: str | None, b_from: str, b_to: str | None) -> bool:
    """to = None heißt 'läuft noch'."""
    a_end = float("inf") if a_to is None else _to_month(a_to, True)
    b_end = float("inf") if b_to is None else _to_month(b_to, True)
    return _to_month(a_from, False) <= b_end and _to_month(b_from, False) <= a_end


def union(a: list[str], b: list[str]) -> list[str]:
    """Vereinigt zwei Listen; die Schreibweise des ersten Vorkommens bleibt ('TypeScript' vor 'typescript')."""
    seen: dict[str, str] = {}
    for value in [*a, *b]:
        key = normalize_name(value)
        if key:
            seen.setdefault(key, value)
    return list(seen.values())


@dataclass
class ConflictSink:
    conflicts: list[Conflict]
    id: str
    label: str

    def merge_field(self, name: str, existing: str | None, incoming: str | None) -> str | None:
        """Das Herz des Musters. Übernimmt den neuen Wert nur, wo vorher nichts stand. Zwei verschiedene gefüllte
        Werte sind ein Konflikt; der bestehende bleibt, bis ein Mensch entscheidet.
        Achtung: None zählt als 'leer'. Ein Feld, in dem None eine eigene Aussage ist (to = None heißt 'läuft
        noch'), wird deshalb von einem Enddatum aus dem Import gefüllt. Das ist hier gewollt."""
        if existing in (None, ""):
            return existing if incoming in (None, "") else incoming
        if incoming in (None, "") or existing == incoming:
            return existing
        self.conflicts.append(Conflict(self.id, self.label, name, str(existing), str(incoming)))
        return existing


T = TypeVar("T")


def merge_list(
    existing: list[T],
    incoming: list[T],
    matches: Callable[[T, T], bool],
    label: Callable[[T], str],
    merge: Callable[[T, T, ConflictSink], T],
    conflicts: list[Conflict],
) -> tuple[list[T], int, int]:
    """Allgemeiner Listen-Merge. Was 'derselbe Eintrag' heißt und wie zwei Einträge verschmelzen, kommt als
    Funktion herein; der Ablauf ist für alle Arten gleich. Liefert (Liste, hinzugefügt, verschmolzen)."""
    result = list(existing)  # Kopie: die übergebene Liste bleibt unverändert
    used_ids = {e.id for e in result}
    added = merged = 0
    for candidate in incoming:
        index = next((i for i, e in enumerate(result) if matches(e, candidate)), None)
        if index is None:
            # Zwei Einträge mit derselben ID: beim nächsten Zugriff über die ID wäre einer still verschwunden.
            if candidate.id in used_ids:
                candidate = replace(candidate, id=str(uuid.uuid4()))
            used_ids.add(candidate.id)
            result.append(candidate)
            added += 1
        else:
            current = result[index]
            result[index] = merge(current, candidate, ConflictSink(conflicts, current.id, label(current)))
            merged += 1
    return result, added, merged


# ---- Anwendung auf zwei Arten von Einträgen ----
# frozen: Einträge werden nie verändert, replace() baut neue. So kann der Merge den alten Bestand nicht beschädigen.
@dataclass(frozen=True)
class Experience:
    id: str
    company: str
    start: str
    end: str | None  # None = läuft noch
    position: str
    technologies: tuple[str, ...] = ()
    confirmed_at: str | None = None  # vom Menschen bestätigt?


LEVELS = ("basic", "good", "expert")


@dataclass(frozen=True)
class Skill:
    id: str
    name: str
    level: str | None = None


@dataclass
class Profile:
    experience: list[Experience] = field(default_factory=list)
    skills: list[Skill] = field(default_factory=list)


@dataclass
class MergeResult:
    profile: Profile
    conflicts: list[Conflict]
    added: dict[str, int]
    merged: dict[str, int]


def _rank(level: str | None) -> int:
    return -1 if level is None else LEVELS.index(level)


def merge_profile(base: Profile, incoming: Profile) -> MergeResult:
    conflicts: list[Conflict] = []
    experience, exp_added, exp_merged = merge_list(
        base.experience, incoming.experience,
        # Name allein reicht nicht: wer zweimal bei derselben Firma war, hat zwei Einträge. Erst Name UND
        # überlappender Zeitraum heißt "dieselbe Station".
        matches=lambda a, b: normalize_name(a.company) == normalize_name(b.company)
        and periods_overlap(a.start, a.end, b.start, b.end),
        label=lambda e: f"{e.company}, {e.position}",
        merge=lambda old, new, sink: replace(
            old,
            position=sink.merge_field("position", old.position, new.position),
            end=sink.merge_field("end", old.end, new.end),
            technologies=tuple(union(list(old.technologies), list(new.technologies))),
            confirmed_at=old.confirmed_at or new.confirmed_at,  # bestätigt schlägt unbestätigt
        ),
        conflicts=conflicts,
    )
    skills, skill_added, skill_merged = merge_list(
        base.skills, incoming.skills,
        matches=lambda a, b: normalize_skill(a.name) == normalize_skill(b.name),
        label=lambda s: s.name,
        # Beim Niveau gewinnt das höhere OHNE Konflikt: zwei Belege für dieselbe Fähigkeit widersprechen sich
        # nicht. Welche Regel gilt, ist eine fachliche Entscheidung je Feld.
        merge=lambda old, new, sink: replace(old, level=new.level if _rank(new.level) > _rank(old.level) else old.level),
        conflicts=conflicts,
    )
    return MergeResult(Profile(experience, skills), conflicts,
                       {"experience": exp_added, "skills": skill_added},
                       {"experience": exp_merged, "skills": skill_merged})


if __name__ == "__main__":
    assert periods_overlap("2020", "2021", "2021-12", None)  # "2021" endet im Dezember
    assert not periods_overlap("2020", "2021-06", "2021-07", None)

    base = Profile(
        experience=[Experience("e1", "Acme GmbH", "2020", None, "Developer", ("TypeScript",))],
        skills=[Skill("s1", "JS", "basic")],
    )
    snapshot = copy.deepcopy(base)

    result = merge_profile(base, Profile(
        experience=[
            # dieselbe Station, anders geschrieben: füllt "end", widerspricht bei "position", bringt eine Technologie mit
            Experience("x1", "ACME-GmbH", "2021-03", "2022-06", "Senior Developer", ("typescript", "Docker"), "2026-01-01"),
            # gleiche Firma, aber Jahre früher: eigene Station. Ihre ID kollidiert mit der bestehenden.
            Experience("e1", "Acme GmbH", "2015", "2016", "Intern"),
        ],
        skills=[Skill("x2", "JavaScript", "expert"), Skill("x3", "Rust")],
    ))

    assert base == snapshot  # der alte Bestand ist unverändert
    assert result.added == {"experience": 1, "skills": 1}
    assert result.merged == {"experience": 1, "skills": 1}

    station, intern = result.profile.experience
    assert station.end == "2022-06"  # Lücke gefüllt
    assert station.position == "Developer"  # bestehender Wert bleibt ...
    assert result.conflicts == [  # ... und der Widerspruch wird gemeldet
        Conflict("e1", "Acme GmbH, Developer", "position", "Developer", "Senior Developer")]
    assert station.technologies == ("TypeScript", "Docker")
    assert station.confirmed_at == "2026-01-01"
    assert intern.position == "Intern" and intern.id != "e1"  # kollidierende ID wurde ersetzt
    assert [(s.name, s.level) for s in result.profile.skills] == [("JS", "expert"), ("Rust", None)]
    print("ok")
