"""Mail-Outbox: in der Transaktion einreihen, per Job senden, SKIP LOCKED (Django + PostgreSQL)

Wozu:      Wer im Request direkt per SMTP sendet, hat drei Probleme: der Request wartet auf den Mailserver,
           ein SMTP-Fehler lässt z. B. die Registrierung scheitern, und rollt die Transaktion danach zurück,
           ist die Mail trotzdem draußen ("Willkommen" für ein Konto, das es nicht gibt). Die Outbox löst
           alle drei: der Request schreibt nur eine Zeile in eine Tabelle, ein Job sendet.
Ablauf:    1. `queue_email()` legt eine Zeile an, in DERSELBEN Transaktion wie die fachliche Änderung.
              Commit -> Mail existiert. Rollback -> keine Mail.
           2. Ein Job (jede Minute) holt einen Stapel mit `SELECT ... FOR UPDATE SKIP LOCKED`.
              Zeilen, die ein anderer Runner gerade hält, werden übersprungen statt abgewartet.
           3. Gesendet -> Zeile löschen. Fehler -> `attempts` hochzählen, Fehlertyp merken.
           4. Nach MAX_ATTEMPTS bleibt die Zeile liegen; der Health-Endpunkt meldet "stuck".
           5. Aufgegebene Zeilen nach einigen Tagen löschen.
Herkunft:  eigenes Projekt (privat): backend/notifications/services.py (queue_email, send_queued_emails, mail_status,
           purge_failed_emails), notifications/models.py (EmailOutbox), backend/tests/test_email_outbox.py
Braucht:   Django 6.1, psycopg 3, PostgreSQL 16 (pip install django "psycopg[binary]"). SKIP LOCKED gibt es
           auch in MySQL 8; SQLite kennt es nicht.
Starten:   createdb outbox_demo && python mail-outbox-skip-locked.py && dropdb outbox_demo
           (anderer DB-Name über die Umgebungsvariable OUTBOX_DB)
Geprüft:   ja, am 2026-11-15 mit `python mail-outbox-skip-locked.py` gegen PostgreSQL 16 (Django 6.1.3, psycopg 3.3.9)

Zusagen und Grenzen:
- Zustellung ist "mindestens einmal": stürzt der Job nach dem SMTP-Versand, aber vor dem Commit ab, kommt
  die Mail beim nächsten Lauf noch einmal. Für Bestätigungsmails ist das in Ordnung.
- Adresse und Text stehen im Projekt verschlüsselt in der Tabelle und werden NIE geloggt, nur Zeilen-ID
  und Fehlertyp (kein `str(exc)`: SMTP-Fehlertexte enthalten oft die Empfängeradresse).
- Lokal fängt ein Mail-Fänger wie Mailpit die Mails ab (EMAIL_HOST=localhost, EMAIL_PORT=1025).

Die Datei ist ein Einzeldatei-Django: Einstellungen und Modell stehen hier zusammen. Im echten Projekt
gehört das Modell in models.py (mit Migration), die Funktionen in services.py, der Job in ein Management-Kommando.
"""

import logging
import os
from datetime import timedelta

import django
from django.conf import settings

if not settings.configured:
    settings.configure(
        DATABASES={"default": {"ENGINE": "django.db.backends.postgresql", "NAME": os.environ.get("OUTBOX_DB", "outbox_demo")}},
        EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",  # Demo: Mails landen in mail.outbox
        DEFAULT_FROM_EMAIL="noreply@example.com",
        USE_TZ=True,
    )
    django.setup()

from django.core.mail import send_mail  # noqa: E402
from django.db import models, transaction  # noqa: E402
from django.db.models.functions import Now  # noqa: E402
from django.utils import timezone  # noqa: E402

logger = logging.getLogger("outbox")

MAX_ATTEMPTS = 5
FAILED_KEEP_DAYS = 7
BATCH = 100
# Betreff über einen festen Schlüssel statt frei wählbar: die Tabelle nimmt nur bekannte Mailarten an.
SUBJECTS = {
    "verify_email": "Confirm your e-mail address",
    "password_reset": "Reset your password",
}


class EmailOutbox(models.Model):
    """Eingereihte Mail. Wird nach dem Senden gelöscht. Kein Fremdschlüssel auf den Benutzer: die Mail
    geht an eine Adresse, nicht an ein Konto (das Konto kann inzwischen gelöscht sein)."""

    to = models.TextField()
    template = models.TextField()
    body = models.TextField()  # fertig gerenderter Text: spätere Template-Änderungen betreffen alte Zeilen nicht
    created_at = models.DateTimeField(db_default=Now())
    attempts = models.IntegerField(db_default=0)
    last_error = models.TextField(null=True)

    class Meta:
        app_label = "outbox_demo"
        db_table = "email_outbox"
        constraints = [
            models.CheckConstraint(condition=models.Q(template__in=list(SUBJECTS)), name="email_outbox_template_valid"),
        ]
        indexes = [models.Index(fields=["created_at"], name="email_outbox_created_idx")]


def queue_email(to: str, template: str, body: str) -> None:
    """Nur einreihen. Läuft in der Transaktion des Aufrufers mit, das ist der ganze Trick."""
    EmailOutbox.objects.create(to=to, template=template, body=body)


def send_queued_emails() -> int:
    """Sendet bis zu BATCH Mails. Darf von mehreren Runnern gleichzeitig laufen."""
    sent = 0
    # select_for_update braucht eine Transaktion; die Sperren halten bis zu ihrem Ende.
    with transaction.atomic():
        rows = list(
            # skip_locked: gesperrte Zeilen NICHT abwarten, sondern auslassen. Ohne das stünden zwei Runner
            # hintereinander an denselben Zeilen an und der zweite schickte sie nach dem ersten noch einmal
            # (bzw. fände sie gelöscht).
            EmailOutbox.objects.select_for_update(skip_locked=True)
            .filter(attempts__lt=MAX_ATTEMPTS)
            .order_by("created_at")[:BATCH]
        )  # list(): die Abfrage (und damit das Sperren) muss HIER laufen, nicht erst irgendwann beim Iterieren
        for row in rows:
            try:
                send_mail(SUBJECTS[row.template], row.body, None, [row.to])
            except Exception as exc:
                # Eine kaputte Mail hält den Stapel nicht auf. Nur der Typ, nie der Text der Ausnahme.
                row.attempts += 1
                row.last_error = type(exc).__name__
                row.save(update_fields=["attempts", "last_error"])
                logger.warning("email %s failed: %s", row.pk, row.last_error)
            else:
                row.delete()
                sent += 1
    return sent


def mail_status() -> str:
    """Für den Health-Endpunkt. 'stuck' heißt: jemand muss nachsehen (SMTP-Zugang, Adresse kaputt).
    Als Feld melden, nicht als fehlgeschlagenen Health-Check: sonst startet der Orchestrator die App neu,
    und davon wird der Mailserver nicht wieder erreichbar."""
    return "stuck" if EmailOutbox.objects.filter(attempts__gte=MAX_ATTEMPTS).exists() else "ok"


def purge_failed_emails(now) -> int:
    """Aufgegebene Mails nicht ewig aufheben (Datensparsamkeit: darin stehen Adressen)."""
    cutoff = now - timedelta(days=FAILED_KEEP_DAYS)
    deleted, _ = EmailOutbox.objects.filter(attempts__gte=MAX_ATTEMPTS, created_at__lt=cutoff).delete()
    return deleted


# ---------------------------------------------------------------------------------------------
# Demo gegen eine echte PostgreSQL-Datenbank
# ---------------------------------------------------------------------------------------------
if __name__ == "__main__":
    import threading

    from django.core import mail
    from django.db import connection

    mail.outbox = []  # die locmem-Ablage legt sonst erst der Django-Testrunner an
    logging.disable(logging.WARNING)
    with connection.schema_editor() as editor:
        editor.create_model(EmailOutbox)
    try:
        # 1. Rollback: keine Zeile, also nie eine Mail
        try:
            with transaction.atomic():
                queue_email("ada@example.com", "verify_email", "Hi Ada")
                raise RuntimeError("sign-up failed after queueing")
        except RuntimeError:
            pass
        assert EmailOutbox.objects.count() == 0

        # 2. Commit: Zeile da, der Job sendet und löscht
        with transaction.atomic():
            queue_email("ada@example.com", "verify_email", "Hi Ada")
        assert send_queued_emails() == 1
        assert [m.to for m in mail.outbox] == [["ada@example.com"]] and EmailOutbox.objects.count() == 0

        # 3. Unbekannte Mailart lehnt die Datenbank ab
        try:
            with transaction.atomic():
                queue_email("ada@example.com", "newsletter", "x")
            raise AssertionError("check constraint missing")
        except django.db.IntegrityError:
            pass

        # 4. SKIP LOCKED: ein anderer Runner (eigene Verbindung in einem Thread) hält die erste Zeile
        queue_email("first@example.com", "verify_email", "1")
        queue_email("second@example.com", "verify_email", "2")
        first_id = EmailOutbox.objects.get(to="first@example.com").pk
        locked, release = threading.Event(), threading.Event()

        def other_runner():
            with transaction.atomic():
                list(EmailOutbox.objects.select_for_update().filter(pk=first_id))
                locked.set()
                release.wait(5)
            connection.close()  # Verbindungen sind pro Thread, selbst schließen

        thread = threading.Thread(target=other_runner)
        thread.start()
        assert locked.wait(5)
        assert send_queued_emails() == 1  # kommt sofort zurück, sendet nur die freie Zeile
        assert mail.outbox[-1].to == ["second@example.com"]
        release.set()
        thread.join()
        assert send_queued_emails() == 1  # jetzt ist auch die erste frei

        # 5. SMTP-Fehler: Zeile bleibt, Versuche zählen hoch, nach MAX_ATTEMPTS meldet Health "stuck"
        queue_email("broken@example.com", "password_reset", "x")
        real_send = send_mail

        def failing_send(*args, **kwargs):
            raise ConnectionRefusedError("smtp down")

        globals()["send_mail"] = failing_send
        for attempt in range(1, MAX_ATTEMPTS + 1):
            assert send_queued_emails() == 0
            row = EmailOutbox.objects.get()
            assert (row.attempts, row.last_error) == (attempt, "ConnectionRefusedError")
        globals()["send_mail"] = real_send
        assert mail_status() == "stuck"
        assert send_queued_emails() == 0  # aufgegebene Zeilen fasst der Job nicht mehr an

        # 6. Aufräumen nach FAILED_KEEP_DAYS
        assert purge_failed_emails(timezone.now()) == 0
        assert purge_failed_emails(timezone.now() + timedelta(days=FAILED_KEEP_DAYS + 1)) == 1
        assert mail_status() == "ok"
        print("ok: Rollback ohne Mail, senden+löschen, SKIP LOCKED, Fehlversuche, stuck, purge")
    finally:
        with connection.schema_editor() as editor:
            editor.delete_model(EmailOutbox)
