"""
Advisory-Lock pro Nutzerpaar: gegenseitiges Like wird genau ein Match (Django)

Wozu:      Zwei Nutzer liken sich im selben Moment. Ohne Sperre sieht keine der beiden Transaktionen
           das Like der anderen (noch nicht committet), und es entsteht gar kein Match. Eine
           Transaktions-Sperre auf das Paar reiht die beiden Likes hintereinander ein.
Ablauf:    1. Die beiden IDs sortieren, damit A->B und B->A denselben Sperrschlüssel bilden.
           2. transaction.atomic() öffnen, pg_advisory_xact_lock(hashtextextended(text, 0)) holen.
           3. Eigenen Swipe speichern (Upsert) und das Gegen-Like prüfen.
           4. Bei Treffer Match per get_or_create anlegen; die Sperre macht das rennfrei.
           5. Nur wenn das Match neu ist, benachrichtigen. Commit gibt die Sperre frei.
Voraussetzung: READ COMMITTED (Django/PostgreSQL-Standard). Unter REPEATABLE READ/SERIALIZABLE (in Django per
           OPTIONS isolation_level oft global gesetzt) entsteht der Snapshot schon vor der Sperre: das Gegen-Like
           bleibt unsichtbar und es gibt gar kein Match. Dann die Sperre als allererstes Statement holen oder wiederholen.
Herkunft:  eigenes Projekt (privat): backend/discover/services.py (swipe), backend/chat/models.py (CHECK user_a < user_b)
Braucht:   PostgreSQL (geprüft mit 16), Python 3.13, Django 6.1, psycopg 3.3.
Starten:   pip install django "psycopg[binary]" && createdb ref_demo && PGDATABASE=ref_demo python advisory-lock-pro-schluessel.django.py
Geprüft:   ja, am 2026-11-15 mit python advisory-lock-pro-schluessel.django.py (PostgreSQL 16, Django 6.1.3, psycopg 3.3.9)
"""
import os
import threading

import django
from django.conf import settings

# Einzeldatei-Aufbau nur für die Demo. In einem Projekt stehen Modelle und Dienstfunktion in einer App.
settings.configure(
    DATABASES={"default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("PGDATABASE", "ref_demo"),
        "USER": os.environ.get("PGUSER", ""),
        "HOST": os.environ.get("PGHOST", ""),
    }},
    INSTALLED_APPS=[],
    USE_TZ=True,
)
django.setup()

from django.db import connection, models, transaction  # noqa: E402  (erst nach setup importierbar)


class Swipe(models.Model):
    swiper_id = models.IntegerField()
    swiped_id = models.IntegerField()
    action = models.CharField(max_length=10)

    class Meta:
        app_label = "demo"
        constraints = [models.UniqueConstraint(fields=["swiper_id", "swiped_id"], name="uq_swipe_pair")]


class Match(models.Model):
    user_a_id = models.IntegerField()
    user_b_id = models.IntegerField()

    class Meta:
        app_label = "demo"
        constraints = [
            # Sortiertes Paar: (1, 2) und (2, 1) können nicht beide als Zeile existieren.
            models.CheckConstraint(condition=models.Q(user_a_id__lt=models.F("user_b_id")), name="chk_match_order"),
            models.UniqueConstraint(fields=["user_a_id", "user_b_id"], name="uq_match_pair"),
        ]


notifications: list[tuple[int, int]] = []  # Stellvertreter für "Benachrichtigung verschicken"


def swipe(me: int, other: int, action: str) -> bool:
    """Speichert den Swipe. True, wenn dadurch ein NEUES Match entstanden ist."""
    low, high = sorted((me, other))
    with transaction.atomic(), connection.cursor() as cur:
        # hashtextextended liefert 64 Bit (hashtext nur 32). Ein Zusammenstoß zweier Paare wäre
        # harmlos: sie warten dann unnötig aufeinander. Der Präfix trennt von anderen Sperren.
        cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"swipe:{low}:{high}"])

        Swipe.objects.update_or_create(swiper_id=me, swiped_id=other, defaults={"action": action})
        if action != "like":
            return False
        # Ab hier sieht man das Like der Gegenseite sicher: sie hat entweder vor uns committet
        # oder wartet noch auf unsere Sperre (und sieht dann unseres).
        if not Swipe.objects.filter(swiper_id=other, swiped_id=me, action="like").exists():
            return False
        # get_or_create ist ohne Sperre ein Rennen (zwei prüfen, zwei legen an, einer scheitert am
        # UNIQUE). Die Paar-Sperre oben reiht es ein; das UNIQUE bleibt als Netz darunter.
        _, created = Match.objects.get_or_create(user_a_id=low, user_b_id=high)
        if created:
            # Erst nach dem Commit verschicken, sonst geht bei einem Rollback eine Nachricht für ein
            # Match hinaus, das es nicht gibt.
            transaction.on_commit(lambda: notifications.append((low, high)))
        return created


# ───────────────────────────── Demo mit Prüfungen ─────────────────────────────
if __name__ == "__main__":
    with connection.schema_editor() as editor:
        editor.create_model(Swipe)
        editor.create_model(Match)
    try:
        results: list[bool] = []
        barrier = threading.Barrier(2)

        def worker(me: int, other: int) -> None:
            try:
                barrier.wait()  # beide Likes möglichst gleichzeitig losschicken
                results.append(swipe(me, other, "like"))
            finally:
                connection.close()  # Django hält pro Thread eine eigene Verbindung

        for _ in range(20):  # mehrere Paare, damit das Rennen ohne Sperre auch wirklich aufträte
            results.clear()
            notifications.clear()
            Swipe.objects.all().delete()
            Match.objects.all().delete()
            barrier.reset()
            threads = [threading.Thread(target=worker, args=pair) for pair in ((1, 2), (2, 1))]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            assert sorted(results) == [False, True], results  # genau einer meldet das neue Match
            assert Match.objects.count() == 1
            assert notifications == [(1, 2)]

        assert swipe(1, 2, "like") is False  # wiederholtes Like: Match besteht schon
        assert swipe(1, 3, "like") is False  # einseitig
        assert swipe(3, 1, "skip") is False  # kein Like zurück
        assert Match.objects.count() == 1
        print("advisory-lock (Django): alle Prüfungen bestanden")
    finally:
        with connection.schema_editor() as editor:
            editor.delete_model(Match)
            editor.delete_model(Swipe)
