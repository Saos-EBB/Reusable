"""
Verschlüsselte Spalte mit Hash für die Suche – Variante AES-256-GCM mit Schlüssel-ID, gebundenem Kontext,
Schlüsselrotation und HMAC (Django)

Wozu:      Personenbezogene Werte (E-Mail, 2FA-Secret, IP) sollen nie im Klartext in der DB stehen, und zwar so,
           dass man den Schlüssel später wechseln kann und ein manipulierter oder verschobener Wert auffällt.
           Ein eigenes Modellfeld macht das unsichtbar: in Python ein str, in der DB ein bytea.
Ablauf:    1. Schlüssel aus der Umgebung lesen: FIELD_KEYS="1:<b64>,2:<b64>", FIELD_KEY_CURRENT, HMAC_KEY.
              Alle Fehler sammeln und zusammen melden.
           2. Schreiben: Blob = 1 Byte Schlüssel-ID · 12 Byte Nonce · Ciphertext + 16 Byte Tag.
              Als zusätzliche Daten (AAD) geht "<tabelle>.<spalte>" in die Prüfsumme ein.
           3. Lesen: Schlüssel-ID aus dem ersten Byte, passenden Schlüssel nehmen, mit derselben AAD entschlüsseln.
           4. Suchen: zweite Spalte mit HMAC-SHA256 des normalisierten Werts (UNIQUE). Das verschlüsselte
              Feld selbst wirft bei jedem Filter außer isnull.
           5. Rotation: neuen Schlüssel in FIELD_KEYS aufnehmen, FIELD_KEY_CURRENT umstellen, alle Zeilen neu
              verschlüsseln, deren erstes Byte nicht die aktuelle ID ist; danach den alten Schlüssel entfernen.
Herkunft:  eigenes Projekt (privat): backend/config/crypto.py, backend/accounts/management/commands/reencrypt_fields.py,
           backend/accounts/backends.py, backend/tests/test_crypto.py, backend/tests/test_encrypted_columns.py
Braucht:   Django 6.1, cryptography 50, psycopg 3, PostgreSQL 16 (wegen get_byte() in der Rotation).
Starten:   createdb ref_crypto_demo && DEMO_DB=ref_crypto_demo python feldverschluesselung-mit-such-hash.django.py
Geprüft:   ja, am 2026-11-15 mit dem Befehl oben gegen PostgreSQL 16 (Django 6.1.3, cryptography 50.0.2)
"""

import base64
import binascii
import hashlib
import hmac
import os

import django
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from django.conf import settings

KEY_BYTES, NONCE_BYTES, TAG_BYTES = 32, 12, 16


def _decode_key(b64: str, name: str) -> bytes:
    try:
        key = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"{name}: not valid base64") from exc
    if len(key) != KEY_BYTES:
        raise ValueError(f"{name}: key must be {KEY_BYTES} bytes, got {len(key)}")
    return key


def load_keys(environ) -> tuple[dict[int, bytes], int, bytes]:
    """Wird in settings.py aufgerufen. Sammelt ALLE Fehler: wer drei Variablen falsch gesetzt hat,
    soll nicht dreimal neu starten müssen."""
    errors: list[str] = []
    keys: dict[int, bytes] = {}
    raw = environ.get("FIELD_KEYS", "")
    if not raw:
        errors.append("FIELD_KEYS is missing")
    for part in filter(None, (p.strip() for p in raw.split(","))):
        key_id, sep, b64 = part.partition(":")
        # 1–255, weil die ID genau ein Byte im Blob belegt.
        if not sep or not key_id.isdigit() or not 1 <= int(key_id) <= 255:
            errors.append("FIELD_KEYS: entries must look like <id 1-255>:<base64>")
            continue
        try:
            keys[int(key_id)] = _decode_key(b64, f"FIELD_KEYS id {key_id}")
        except ValueError as exc:
            errors.append(str(exc))

    current_raw = environ.get("FIELD_KEY_CURRENT", "")
    current = int(current_raw) if current_raw.isdigit() else None
    if current is None:
        errors.append("FIELD_KEY_CURRENT is missing or not a number")
    elif keys and current not in keys:
        errors.append(f"FIELD_KEY_CURRENT={current} is not in FIELD_KEYS")

    hmac_key = b""
    if not environ.get("HMAC_KEY"):
        errors.append("HMAC_KEY is missing")
    else:
        try:
            hmac_key = _decode_key(environ["HMAC_KEY"], "HMAC_KEY")
        except ValueError as exc:
            errors.append(str(exc))

    if errors:
        raise ValueError("; ".join(errors))
    return keys, current, hmac_key


def _b64key() -> str:
    return base64.b64encode(os.urandom(KEY_BYTES)).decode()


# Demo-Umgebung. Echt: einmal erzeugen (`python -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"`)
# und im Secret-Speicher ablegen.
DEMO_ENV = {"FIELD_KEYS": f"1:{_b64key()}", "FIELD_KEY_CURRENT": "1", "HMAC_KEY": _b64key()}
FIELD_KEYS, FIELD_KEY_CURRENT, HMAC_KEY = load_keys(DEMO_ENV)

settings.configure(
    DATABASES={"default": {"ENGINE": "django.db.backends.postgresql", "NAME": os.environ.get("DEMO_DB", "ref_crypto_demo")}},
    INSTALLED_APPS=[],
    FIELD_KEYS=FIELD_KEYS,
    FIELD_KEY_CURRENT=FIELD_KEY_CURRENT,
    HMAC_KEY=HMAC_KEY,
)
django.setup()

from django.core.exceptions import FieldError  # noqa: E402
from django.db import connection, models, transaction  # noqa: E402


class DecryptionError(Exception):
    """Blob verändert, aus einer anderen Spalte kopiert oder mit unbekanntem Schlüssel geschrieben."""


def encrypt(text: str, aad: str) -> bytes:
    key_id = settings.FIELD_KEY_CURRENT
    # Zufällige 96-Bit-Nonce pro Wert. Bei GCM darf sich eine Nonce unter demselben Schlüssel nie
    # wiederholen; mit Zufall ist das bis etwa 2^32 Werte pro Schlüssel unbedenklich.
    nonce = os.urandom(NONCE_BYTES)
    ciphertext = AESGCM(settings.FIELD_KEYS[key_id]).encrypt(nonce, text.encode(), aad.encode())
    return bytes([key_id]) + nonce + ciphertext  # encrypt() hängt den Tag schon an


def decrypt(blob: bytes, aad: str) -> str:
    if len(blob) < 1 + NONCE_BYTES + TAG_BYTES:
        raise DecryptionError("ciphertext too short")
    key = settings.FIELD_KEYS.get(blob[0])
    if key is None:
        raise DecryptionError(f"unknown key id {blob[0]}")
    nonce, ciphertext = blob[1 : 1 + NONCE_BYTES], blob[1 + NONCE_BYTES :]
    try:
        return AESGCM(key).decrypt(nonce, ciphertext, aad.encode()).decode()
    except InvalidTag as exc:
        # Anders als bei CBC gibt es hier nie "Müll": entweder der Wert stimmt oder es knallt.
        raise DecryptionError("authentication failed (tampered, wrong column or wrong key)") from exc


def hmac_hash(value: str) -> bytes:
    """Such-Hash. HMAC mit eigenem Schlüssel statt sha256(wert + salt): ohne den Schlüssel kann niemand
    Kandidaten durchprobieren, und der Schlüssel ist von den Verschlüsselungs-Schlüsseln getrennt.
    Dieser Schlüssel ist NICHT rotierbar, ohne alle Hash-Spalten aus den entschlüsselten Werten neu zu bauen."""
    return hmac.new(settings.HMAC_KEY, value.encode(), hashlib.sha256).digest()


class EncryptedTextField(models.BinaryField):
    """str in Python, AES-GCM-bytea in der DB."""

    @property
    def aad(self) -> str:
        # Bindet den Ciphertext an seine Spalte. Wer per SQL einen Blob von users.email nach
        # messages.text kopiert, bekommt beim Lesen einen Fehler statt fremden Klartext.
        # Folge: Tabelle oder Spalte umbenennen heißt neu verschlüsseln.
        return f"{self.model._meta.db_table}.{self.column}"

    def get_lookup(self, lookup_name):
        # filter(email_encrypted="x") würde nie etwas finden (jeder Blob ist anders) und sähe wie
        # "nicht vorhanden" aus. Lieber laut scheitern und auf die Hash-Spalte verweisen.
        if lookup_name != "isnull":
            raise FieldError(
                f"{self.model.__name__}.{self.name} is encrypted and can't be filtered "
                f"('{lookup_name}'); use a hash column instead"
            )
        return super().get_lookup(lookup_name)

    def get_transform(self, name):
        return None

    def to_python(self, value):
        return value  # BinaryField würde sonst str als base64 deuten

    def get_db_prep_value(self, value, connection, prepared=False):
        if value is None:
            return None
        return super().get_db_prep_value(encrypt(value, self.aad), connection, prepared)

    def from_db_value(self, value, expression, connection):
        if value is None:
            return None
        return decrypt(bytes(value), self.aad)  # psycopg liefert memoryview


def reencrypt(model, field: EncryptedTextField) -> int:
    """Kern des Management-Kommandos `reencrypt_fields`: alles, was nicht mit dem aktuellen Schlüssel
    geschrieben ist, neu verschlüsseln. get_byte(spalte, 0) liest die Schlüssel-ID direkt in SQL, so
    werden nur betroffene Zeilen geladen und ein zweiter Lauf findet nichts mehr (idempotent).
    Rohes SQL, weil das Feld über das ORM immer schon entschlüsselt ankäme."""
    qn = connection.ops.quote_name
    table, column, pk = qn(model._meta.db_table), qn(field.column), qn(model._meta.pk.column)
    with transaction.atomic(), connection.cursor() as cur:
        cur.execute(
            f"SELECT {pk}, {column} FROM {table} "
            f"WHERE {column} IS NOT NULL AND get_byte({column}, 0) <> %s FOR UPDATE",
            [settings.FIELD_KEY_CURRENT],
        )
        rows = cur.fetchall()
        for row_pk, blob in rows:
            fresh = encrypt(decrypt(bytes(blob), field.aad), field.aad)
            cur.execute(f"UPDATE {table} SET {column} = %s WHERE {pk} = %s", [fresh, row_pk])
    return len(rows)


# --- Beispielmodell -------------------------------------------------------------------------------------


def normalize_email(email: str) -> str:
    return email.strip().lower()


class Member(models.Model):
    email_encrypted = EncryptedTextField()
    email_hash = models.BinaryField(unique=True)  # 32 Byte HMAC, hierüber wird gesucht
    note = EncryptedTextField(null=True)

    class Meta:
        app_label = "demo"
        db_table = "demo_members"

    @classmethod
    def create(cls, email: str) -> "Member":
        normalized = normalize_email(email)
        return cls.objects.create(email_encrypted=normalized, email_hash=hmac_hash(normalized))

    @classmethod
    def by_email(cls, email: str) -> "Member | None":
        return cls.objects.filter(email_hash=hmac_hash(normalize_email(email))).first()


# --- Demo -----------------------------------------------------------------------------------------------

if __name__ == "__main__":
    with connection.cursor() as cur:
        cur.execute("DROP TABLE IF EXISTS demo_members")
    with connection.schema_editor() as editor:
        editor.create_model(Member)

    def raw(column: str, pk: int) -> bytes:
        with connection.cursor() as cur:
            cur.execute(f"SELECT {column} FROM demo_members WHERE id = %s", [pk])
            return bytes(cur.fetchone()[0])

    try:
        anna = Member.create("  Anna@Example.com ")
        Member.create("ben@example.com")

        # In der DB steht kein Klartext, das erste Byte ist die Schlüssel-ID.
        blob = raw("email_encrypted", anna.pk)
        assert b"example.com" not in blob and blob[0] == 1

        # Suchen geht über den HMAC, lesen liefert wieder str.
        assert Member.by_email("ANNA@example.com").email_encrypted == "anna@example.com"
        assert Member.by_email("nobody@example.com") is None

        # Filtern auf dem verschlüsselten Feld scheitert laut; isnull bleibt erlaubt.
        try:
            Member.objects.filter(email_encrypted="anna@example.com").exists()
            raise AssertionError("Filter auf verschlüsseltem Feld muss werfen")
        except FieldError:
            pass
        assert Member.objects.filter(note__isnull=True).count() == 2

        # Gebundener Kontext: Blob in eine andere Spalte kopiert → nicht lesbar.
        with connection.cursor() as cur:
            cur.execute("UPDATE demo_members SET note = email_encrypted WHERE id = %s", [anna.pk])
        try:
            Member.objects.get(pk=anna.pk)
            raise AssertionError("verschobener Ciphertext muss auffallen")
        except DecryptionError:
            pass

        # Manipulation: ein gekipptes Bit fällt am Tag auf.
        tampered = bytearray(blob)
        tampered[-1] ^= 1
        try:
            decrypt(bytes(tampered), "demo_members.email_encrypted")
            raise AssertionError("manipulierter Ciphertext muss auffallen")
        except DecryptionError:
            pass
        with connection.cursor() as cur:
            cur.execute("UPDATE demo_members SET note = NULL")

        # Rotation: Schlüssel 2 dazu und aktuell machen. Alte Werte bleiben lesbar (ID 1 steht im Blob).
        settings.FIELD_KEYS[2] = os.urandom(KEY_BYTES)
        settings.FIELD_KEY_CURRENT = 2
        assert Member.by_email("anna@example.com").email_encrypted == "anna@example.com"
        field = Member._meta.get_field("email_encrypted")
        assert reencrypt(Member, field) == 2
        assert reencrypt(Member, field) == 0  # zweiter Lauf: nichts mehr zu tun
        assert raw("email_encrypted", anna.pk)[0] == 2
        # Erst jetzt darf Schlüssel 1 weg.
        del settings.FIELD_KEYS[1]
        assert Member.by_email("anna@example.com").email_encrypted == "anna@example.com"

        # Konfigurationsfehler kommen gesammelt.
        try:
            load_keys({"FIELD_KEYS": "1:abc,x:y", "FIELD_KEY_CURRENT": "3"})
            raise AssertionError
        except ValueError as exc:
            assert str(exc).count(";") >= 2, str(exc)

        print("ok: verschlüsselt, über HMAC gefunden, Kontext gebunden, Schlüssel rotiert")
    finally:
        with connection.cursor() as cur:
            cur.execute("DROP TABLE IF EXISTS demo_members")
