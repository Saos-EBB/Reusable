"""
Mails Datensätzen zuordnen: Adresse, rekonstruierter Betreff, mehrdeutig heißt nichts setzen
Wozu:      Ein Programm hat Mails verschickt (hier: Bewerbungen), aber weder Message-ID noch Betreff
           gespeichert. Später sollen gesendete Mails und eingehende Antworten wieder dem richtigen Datensatz
           zugeordnet werden. Das geht nur als Heuristik, und eine falsche Zuordnung ist schlimmer als keine.
Ablauf:    1. Betreff rekonstruieren: er wurde aus Titel + Firma gebaut, also lässt er sich neu berechnen.
           2. Antwort-Betreff bereinigen: "Re:/AW:/WG:/Fwd:" und Tags wie "[extern]-" wiederholt vorn abschälen.
           3. Gesendete Mails: Treffer über exakte Empfängeradresse ODER Betreff; teilen sich mehrere Datensätze
              die Adresse, entscheidet nur der Betreff; die älteste Mail zählt.
           4. Antworten: (a) Betreff passt auf genau einen Datensatz -> zugeordnet, egal welche Absender-Domain;
              (b) sonst Domain: genau ein Kandidat oder Betreff trennt -> zugeordnet;
              (c) Domain passt, aber mehrere Kandidaten -> als Kandidatenliste an den Menschen.
           5. Nur Lücken füllen, vorhandene Werte nie überschreiben.
Herkunft:  eigenes Projekt (privat): lib/mail-match.ts, test/mail-match.test.ts (TypeScript, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 mail-zuordnung-heuristik.py
Geprüft:   ja, am 2026-11-15 mit python3 mail-zuordnung-heuristik.py

Besser als jede Heuristik: beim Senden die Message-ID speichern und Antworten über die Header
In-Reply-To/References zuordnen. Das Muster hier ist für Altbestände, bei denen das versäumt wurde.
"""
import re
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone


@dataclass(frozen=True)
class Application:
    id: str
    title: str
    company: str = "Acme"
    email: str | None = "jobs@example.com"  # Empfängeradresse; kann fehlen
    sent_at: datetime | None = None
    reply_received_at: datetime | None = None


@dataclass(frozen=True)
class SentMail:
    to: tuple[str, ...]
    subject: str
    date: datetime


@dataclass(frozen=True)
class InboxReply:
    sender: str
    subject: str
    date: datetime


@dataclass
class ReplyClassification:
    matched: list[tuple[Application, InboxReply]] = field(default_factory=list)
    # Gehört sicher zu einer der Kandidaten, aber nicht klar zu welcher. Die Entscheidung trifft ein Mensch.
    ambiguous: list[tuple[InboxReply, list[str]]] = field(default_factory=list)


def expected_subject(app: Application) -> str:
    """Dieselbe Regel, mit der der Betreff beim Versenden gebaut wurde. Solange Versand und Abgleich diese eine
    Funktion teilen, muss der Betreff nicht gespeichert werden."""
    # casefold statt lower: für Vergleiche gedacht ("ß" und "ss" werden gleich).
    return f"bewerbung als {app.title} bei {app.company}".casefold()


_PREFIX_RE = re.compile(r"^\s*(re|aw|antwort|wg|fwd|fw)\s*:\s*", re.IGNORECASE)
_TAG_RE = re.compile(r"^\s*\[[^\]]*\]\s*-?\s*")


def normalize_reply_subject(subject: str) -> str:
    """'AW: [extern]- Re: Betreff ' -> 'betreff'. Mailprogramme hängen Präfixe davor, oft mehrfach; Firmen-Gateways
    setzen Tags in eckigen Klammern dazu. In einer Schleife abschälen, bis sich nichts mehr ändert: ein einzelner
    Durchlauf erwischt 'AW: [extern]- Re:' nicht."""
    s = subject.strip()
    while True:
        peeled = _TAG_RE.sub("", _PREFIX_RE.sub("", s))
        if peeled == s:
            break
        s = peeled
    return " ".join(s.split()).casefold()


def _domain(email: str) -> str:
    return email.rpartition("@")[2].lower()


def match_sent(mails: list[SentMail], applications: list[Application]) -> list[tuple[Application, SentMail]]:
    """Ordnet gesendete Mails den Datensätzen OHNE sent_at zu. Bewusst kein Punktesystem: zwei klare Schlüssel
    (Adresse, Betreff), und wenn es mehrdeutig bleibt, wird nichts gesetzt."""
    open_apps = [a for a in applications if a.sent_at is None]  # nur Lücken füllen, nie überschreiben
    matches = []
    for app in open_apps:
        address = app.email.lower() if app.email else None
        subject = expected_subject(app)

        def subject_hits(m: SentMail) -> bool:
            return m.subject.strip().casefold() == subject

        # Zwei gleichwertige Schlüssel: die Adresse kann im Datensatz fehlen, der Betreff ist immer berechenbar.
        hits = [m for m in mails if subject_hits(m) or (address and address in (t.lower() for t in m.to))]
        if not hits:
            continue
        # Mehrere offene Datensätze an dieselbe Adresse (zwei Stellen bei einer Firma): dann zählt nur der Betreff.
        shared = address and sum(1 for o in open_apps if o.email and o.email.lower() == address) > 1
        usable = [m for m in hits if subject_hits(m)] if shared else hits
        if not usable:
            continue  # mehrdeutig: lieber nichts setzen als raten
        # Die älteste Mail ist die eigentliche Bewerbung, spätere an dieselbe Adresse sind Nachfragen.
        matches.append((app, min(usable, key=lambda m: m.date)))
    return matches


def classify_replies(replies: list[InboxReply], applications: list[Application]) -> ReplyClassification:
    sent = [a for a in applications if a.sent_at and a.email]
    result = ReplyClassification()
    for reply in replies:
        subject = normalize_reply_subject(reply.subject)
        # Eine Antwort kann nicht vor der Bewerbung gekommen sein.
        possible = [a for a in sent if a.sent_at <= reply.date]

        # (a) Betreff schlägt Domain. Firmen antworten oft von einer anderen Domain als der angeschriebenen
        #     (Tochterfirma, Bewerberportal, Weiterleitung). Aber nur bei GENAU einem Treffer.
        by_subject = [a for a in possible if expected_subject(a) == subject]
        if len(by_subject) == 1:
            result.matched.append((by_subject[0], reply))
            continue

        # (b) Domain des Absenders gegen die Domain der angeschriebenen Adresse.
        candidates = [a for a in possible if _domain(a.email) == _domain(reply.sender)]
        if not candidates:
            continue  # keine Verbindung: nicht anfassen, auch nicht anbieten
        narrowed = [a for a in candidates if expected_subject(a) == subject]
        if len(narrowed) == 1 or len(candidates) == 1:
            result.matched.append(((narrowed if len(narrowed) == 1 else candidates)[0], reply))
            continue

        # (c) Mehrdeutig: die noch unbeantworteten Kandidaten zur Auswahl anbieten.
        unanswered = [a.id for a in candidates if a.reply_received_at is None]
        if unanswered:
            result.ambiguous.append((reply, unanswered))
    return result


if __name__ == "__main__":  # Adressen nur auf example.com / example.org
    def day(d: int) -> datetime:
        return datetime(2026, 7, d, tzinfo=timezone.utc)  # immer mit Zeitzone: naive und bewusste Zeiten lassen sich nicht vergleichen

    SUBJECT_JUNIOR = "Bewerbung als Junior Developer bei Acme"
    assert normalize_reply_subject(f"AW: [extern]- Re:  {SUBJECT_JUNIOR} ") == SUBJECT_JUNIOR.casefold()

    # Gesendete Mails
    junior, senior = Application("j", "Junior Developer"), Application("s", "Senior Developer")
    follow_up = SentMail(("jobs@example.com",), "Nachfrage zu meiner Bewerbung", day(20))
    original = SentMail(("Jobs@Example.com",), SUBJECT_JUNIOR, day(5))
    assert match_sent([follow_up, original], [junior])[0][1] is original  # die älteste, nicht die Nachfrage
    assert [a.id for a, _ in match_sent([original], [junior, senior])] == ["j"]  # der Betreff trennt
    assert match_sent([follow_up], [junior, senior]) == []  # geteilte Adresse, Betreff sagt nichts
    assert match_sent([original], [replace(junior, sent_at=day(1))]) == []  # nie überschreiben
    assert len(match_sent([original], [replace(junior, email=None)])) == 1  # ohne Adresse: Betreff reicht

    # Antworten
    junior, senior = replace(junior, sent_at=day(5)), replace(senior, sent_at=day(6))

    def reply(sender: str, subject: str, d: int = 10) -> InboxReply:
        return InboxReply(sender, subject, day(d))

    r = classify_replies([reply("hr@example.org", f"AW: {SUBJECT_JUNIOR}")], [junior, senior])
    assert [a.id for a, _ in r.matched] == ["j"]  # (a) andere Domain, eindeutiger Betreff

    r = classify_replies([reply("jobs@example.com", f"AW: {SUBJECT_JUNIOR}", 2)], [junior])
    assert not r.matched and not r.ambiguous  # vor dem Versand kann keine Antwort kommen

    r = classify_replies([reply("hr@example.com", "Ihre Bewerbung")], [junior])
    assert [a.id for a, _ in r.matched] == ["j"]  # (b) Domain passt, nur ein Kandidat

    r = classify_replies([reply("hr@example.com", "Ihre Bewerbung")], [junior, senior])
    assert not r.matched and r.ambiguous[0][1] == ["j", "s"]  # (c) an den Menschen

    r = classify_replies([reply("hr@example.com", "Ihre Bewerbung")], [replace(junior, reply_received_at=day(8)), senior])
    assert r.ambiguous[0][1] == ["s"]  # schon beantwortete fallen aus der Auswahl

    twin = Application("t", "Junior Developer", email="office@example.net", sent_at=day(5))
    r = classify_replies([reply("x@example.org", f"Re: {SUBJECT_JUNIOR}")], [junior, twin])
    assert not r.matched and not r.ambiguous  # gleicher Betreff zweimal, dritte Domain: nicht raten
    print("ok")
