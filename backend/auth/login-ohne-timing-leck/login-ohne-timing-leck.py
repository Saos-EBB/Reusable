"""
Login per E-Mail-HMAC ohne Zeitunterschied und sparsame Session-User-Abfrage

Wozu:      Zwei Stellen im Login-Pfad, die man leicht falsch macht:
           (1) Ist die Adresse unbekannt, antwortet ein naiver Login sofort; ist sie bekannt, erst nach dem
               teuren Passwort-Hash. Über die Antwortzeit lässt sich so herausfinden, wer ein Konto hat.
           (2) Der User jeder Session wird bei JEDEM Request geladen. Über das ORM mit allen Spalten und
               einem zweiten Zugriff fürs Profil ist das der teuerste Teil vieler Requests (im Projekt
               gemessen: 12 % der CPU aller Requests unter Last).
Ablauf:    Login:   1. E-Mail normalisieren (strip, lower)  2. HMAC bilden  3. User über die Hash-Spalte suchen
                    4. nicht gefunden → trotzdem EINMAL hashen, dann None  5. gefunden → Passwort prüfen
                    6. dem Aufrufer immer dieselbe Fehlermeldung geben.
           Session: 1. eine ausgeschriebene SQL-Abfrage: nur die gebrauchten User-Spalten + LEFT JOIN Profil
                    2. Model.from_db() baut daraus Objekte  3. Profil in _state.fields_cache legen,
                    damit user.profile keine Query auslöst.
Herkunft:  eigenes Projekt (privat): backend/accounts/backends.py, backend/tests/test_session_user.py
Braucht:   Django 6.1, argon2-cffi 25 (geprüft mit Python 3.13). Keine Dienste: SQLite im Speicher.
           Das SQL dazu für PostgreSQL steht in login-ohne-timing-leck.sql.
Starten:   python login-ohne-timing-leck.py
Geprüft:   ja, am 2026-11-15 mit `python login-ohne-timing-leck.py` (Django 6.1.3, argon2-cffi 25.1.0)
"""

import hashlib
import hmac
import time

import django
from django.conf import settings

settings.configure(
    DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
    INSTALLED_APPS=["django.contrib.contenttypes", "django.contrib.auth"],
    PASSWORD_HASHERS=["django.contrib.auth.hashers.Argon2PasswordHasher"],
    HMAC_KEY=b"demo-key-nur-fuer-dieses-beispiel",  # echt: 32 Zufallsbytes aus dem Secret-Speicher
)
django.setup()

from django.contrib.auth.backends import BaseBackend  # noqa: E402
from django.contrib.auth.hashers import check_password, make_password  # noqa: E402
from django.db import connection, models  # noqa: E402


def normalize_email(email: str) -> str:
    return email.strip().lower()


def hmac_hash(value: str) -> bytes:
    return hmac.new(settings.HMAC_KEY, value.encode(), hashlib.sha256).digest()


class Member(models.Model):
    """Die E-Mail liegt verschlüsselt in email_encrypted (hier nur angedeutet, siehe Eintrag
    feldverschluesselung-mit-such-hash); gesucht wird über email_hash."""

    email_encrypted = models.BinaryField(null=True)
    email_hash = models.BinaryField(null=True, unique=True)
    password = models.CharField(max_length=200)
    role = models.CharField(max_length=20, default="user")
    blocked = models.BooleanField(default=False)

    class Meta:
        app_label = "demo"
        db_table = "members"

    def can_login(self) -> bool:
        return not self.blocked


class Profile(models.Model):
    member = models.OneToOneField(Member, models.CASCADE, primary_key=True, related_name="profile")
    nickname = models.CharField(max_length=50)
    bio = models.TextField(default="")
    hide_profanity = models.BooleanField(default=False)

    class Meta:
        app_label = "demo"
        db_table = "profiles"


# --- Login ---------------------------------------------------------------------------------------------


def verify_credentials(email: str, password: str) -> Member | None:
    """User, dessen Passwort stimmt – unabhängig davon, ob er sich einloggen DARF. Die Trennung ist
    Absicht: der Aufrufer kann einem Gesperrten mit richtigem Passwort den Grund nennen, ohne dass
    jemand ohne Passwort erfährt, ob das Konto existiert."""
    member = Member.objects.filter(email_hash=hmac_hash(normalize_email(email))).first()
    if member is None:
        # Trotzdem einmal hashen, damit die unbekannte Adresse genauso lange braucht wie die bekannte.
        # Das Ergebnis wird weggeworfen. (Djangos eigenes ModelBackend macht dasselbe.)
        make_password(password)
        return None
    return member if check_password(password, member.password) else None


# --- Session-User in einer Abfrage ---------------------------------------------------------------------

# Spalten, die jeder Request braucht. Die E-Mail-Spalten bleiben draußen: groß, selten gebraucht, und
# was nicht geladen wird, kann nicht versehentlich im Log landen.
_COLUMNS = [f for f in Member._meta.concrete_fields if f.name not in ("email_encrypted", "email_hash")]
_ATTNAMES = [f.attname for f in _COLUMNS]
# Einmal beim Import zusammengebaut, aus den Modell-Metadaten: benennt jemand eine Spalte um,
# stimmt das SQL weiter. Der einzige Parameter (%s) ist die ID, nichts wird hineinformatiert.
_SESSION_USER_SQL = (
    "SELECT "
    + ", ".join(f'm."{f.column}"' for f in _COLUMNS)
    + f', p."{Profile._meta.pk.column}", p."hide_profanity"'
    + f' FROM "{Member._meta.db_table}" m'
    + f' LEFT JOIN "{Profile._meta.db_table}" p ON p."{Profile._meta.pk.column}" = m."id"'
    + ' WHERE m."id" = %s'
)


class EmailBackend(BaseBackend):
    def authenticate(self, request, email=None, password=None, **kwargs):
        if email is None or password is None:
            return None
        member = verify_credentials(email, password)
        return member if member is not None and member.can_login() else None

    def get_user(self, user_id):
        """Läuft bei jedem Request mit Session."""
        try:
            user_id = int(user_id)  # die Session speichert die ID als String
        except (TypeError, ValueError):
            return None
        with connection.cursor() as cursor:
            cursor.execute(_SESSION_USER_SQL, [user_id])
            row = cursor.fetchone()
        if row is None:
            return None
        # from_db ist der Weg, den auch das ORM nimmt: Felder, die nicht in der Liste stehen, gelten als
        # "deferred" und werden beim ersten Zugriff einzeln nachgeladen. Es geht also nichts kaputt,
        # wenn doch einmal jemand member.email_hash liest; es kostet dann eine Query.
        member = Member.from_db(connection.alias, _ATTNAMES, row[:-2])
        if row[-2] is not None:  # LEFT JOIN hat ein Profil gefunden
            profile = Profile.from_db(connection.alias, ["member_id", "hide_profanity"], row[-2:])
            # Beide Richtungen in den Cache legen, so wie select_related es täte.
            profile._state.fields_cache["member"] = member
            member._state.fields_cache["profile"] = profile
        else:
            # None im Cache heißt "nachgesehen, gibt es nicht": der Zugriff wirft DoesNotExist, ohne Query.
            member._state.fields_cache["profile"] = None
        return member if member.can_login() else None


# --- Demo ----------------------------------------------------------------------------------------------

if __name__ == "__main__":
    from django.test.utils import CaptureQueriesContext

    with connection.schema_editor() as editor:
        editor.create_model(Member)
        editor.create_model(Profile)

    def create(email, password, **extra):
        return Member.objects.create(
            email_encrypted=b"<ciphertext>", email_hash=hmac_hash(normalize_email(email)),
            password=make_password(password), **extra,
        )

    anna = create("anna@example.com", "a-long-password-1")
    Profile.objects.create(member=anna, nickname="Anna", hide_profanity=True)
    loner = create("loner@example.com", "a-long-password-2")
    blocked = create("blocked@example.com", "a-long-password-3", blocked=True)
    backend = EmailBackend()

    # Login: Schreibweise der Adresse egal; falsches Passwort und unbekannte Adresse sehen gleich aus.
    assert backend.authenticate(None, email="  ANNA@example.com ", password="a-long-password-1") == anna
    assert backend.authenticate(None, email="anna@example.com", password="wrong") is None
    assert backend.authenticate(None, email="nobody@example.com", password="wrong") is None
    # Gesperrt: Passwort stimmt (verify_credentials), Login trotzdem nicht.
    assert verify_credentials("blocked@example.com", "a-long-password-3") == blocked
    assert backend.authenticate(None, email="blocked@example.com", password="a-long-password-3") is None

    # Zeit: unbekannte Adresse kostet ungefähr so viel wie ein falsches Passwort.
    def seconds(email):
        start = time.perf_counter()
        for _ in range(5):
            verify_credentials(email, "wrong")
        return time.perf_counter() - start

    known, unknown = seconds("anna@example.com"), seconds("nobody@example.com")
    assert 0.5 < unknown / known < 2, (known, unknown)

    # Session-User: genau eine Query, Profil inklusive.
    with CaptureQueriesContext(connection) as queries:
        user = backend.get_user(str(anna.pk))
        hide = user.profile.hide_profanity
        back = user.profile.member
    assert len(queries) == 1, [q["sql"] for q in queries]
    assert hide is True and back is user
    assert (user.pk, user.role, user.password) == (anna.pk, "user", anna.password)
    assert "email_encrypted" not in queries[0]["sql"]
    assert user.get_deferred_fields() == {"email_encrypted", "email_hash"}
    assert user.profile.get_deferred_fields() == {"nickname", "bio"}
    assert bytes(user.email_hash) == hmac_hash("anna@example.com")  # lädt bei Bedarf nach

    # Ohne Profil: DoesNotExist wie beim ORM, aber ohne zweite Query.
    with CaptureQueriesContext(connection) as queries:
        loaded = backend.get_user(loner.pk)
        try:
            loaded.profile
            raise AssertionError("ohne Profil muss der Zugriff werfen")
        except Profile.DoesNotExist:
            pass
    assert len(queries) == 1

    # Gesperrt, unbekannt, Unsinn → None (Unsinn ohne Query).
    assert backend.get_user(blocked.pk) is None
    assert backend.get_user(987654321) is None
    with CaptureQueriesContext(connection) as queries:
        assert backend.get_user("abc") is None and backend.get_user(None) is None
    assert len(queries) == 0

    print(f"ok: Login bekannt {known:.2f} s / unbekannt {unknown:.2f} s (je 5 Versuche), Session-User in 1 Query")
