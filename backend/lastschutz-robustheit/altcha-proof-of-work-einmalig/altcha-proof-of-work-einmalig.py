"""
Bot-Schutz per Proof-of-Work (ALTCHA), jede Lösung nur einmal gültig

Wozu:      Registrierung und andere Schreibwege neuer Konten sollen für Bots teuer sein, ohne Captcha-Bilder
           und ohne fremden Dienst. Der Browser muss eine kleine Rechenaufgabe lösen (ALTCHA-Widget).
           Das Protokoll allein prüft nur, ob eine Lösung stimmt: Wer EINE Aufgabe löst, könnte dieselbe
           Lösung bis zum Ablauf beliebig oft einreichen. Deshalb merkt sich der Server jede eingelöste Lösung.
Ablauf:    1. GET /challenge: Server erzeugt eine Aufgabe mit Ablaufzeit, signiert mit einem HMAC-Schlüssel.
           2. Der Client sucht die Zahl, deren Hash passt, und schickt Aufgabe + Zahl + Signatur als Base64.
           3. Server prüft Signatur, Lösung und Ablaufzeit (Bibliothek).
           4. Server merkt die Signatur im Cache: `cache.add(key, 1, ttl)`. add legt nur an, wenn der
              Schlüssel fehlt, und sagt, ob er neu war. False = schon benutzt = ablehnen.
           5. Etablierte Konten (bestätigte Mail + Alter des Kontos, oder 2FA) überspringen die Aufgabe.
Herkunft:  eigenes Projekt (privat): backend/accounts/altcha.py, backend/tests/test_bot_protection.py,
           backend/conftest.py (kleine Aufgaben im Test)
Braucht:   altcha 2.3 (Python), Django 6.1 (nur für den Cache; Produktion: Redis-Cache, damit alle
           Prozesse dieselbe Merkliste sehen). Im Browser das ALTCHA-Widget.
Starten:   pip install altcha django && python altcha-proof-of-work-einmalig.py
Geprüft:   ja, am 2026-11-15 mit python altcha-proof-of-work-einmalig.py (Python 3.13, altcha 2.3.0, Django 6.1.3)
"""

from datetime import timedelta

from django.conf import settings

if not settings.configured:  # nur für die Ein-Datei-Demo
    settings.configure(
        # Produktion: "django.core.cache.backends.redis.RedisCache". LocMemCache gilt nur pro Prozess;
        # bei mehreren Workern ließe sich jede Lösung einmal PRO WORKER einlösen.
        CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
        USE_TZ=True,
        ALTCHA_HMAC_KEY="demo-key-nur-fuer-das-beispiel",  # echt: langer Zufallswert aus der Umgebung
        # Schwierigkeit = obere Grenze der gesuchten Zahl. Im Test klein halten, sonst rechnet jeder
        # Test sekundenlang. Produktion: Standard der Bibliothek (1 000 000) oder nach Messung.
        ALTCHA_MAX_NUMBER=1000,
    )

from altcha import ChallengeOptionsV1, PayloadV1, create_challenge_v1, solve_challenge_v1, verify_solution_v1  # noqa: E402
from django.core.cache import cache  # noqa: E402
from django.utils import timezone  # noqa: E402

VALID_FOR = timedelta(minutes=10)


class AltchaUnavailable(Exception):
    """Schlüssel fehlt → HTTP 503. Die Registrierung bleibt zu."""


class AltchaInvalid(Exception):
    """Lösung fehlt, ist falsch, abgelaufen oder schon benutzt → HTTP 422. Nach außen EIN Fehler:
    Welcher der vier Fälle es war, hilft nur dem Angreifer."""


def _key() -> str:
    # Fehlt der Schlüssel, wird NICHT "dann eben ohne Schutz" weitergemacht. Ein leerer Schlüssel
    # hieße außerdem: Jeder kann sich gültige Aufgaben selbst signieren.
    if not settings.ALTCHA_HMAC_KEY:
        raise AltchaUnavailable()
    return settings.ALTCHA_HMAC_KEY


def new_challenge(valid_for: timedelta = VALID_FOR) -> dict:
    # Nie länger gültig als die Sperre im Cache (gleiche Konstante VALID_FOR): sonst wäre der Eintrag
    # schon verfallen, die Lösung aber noch gültig und ließe sich erneut einlösen. Kürzer ist erlaubt.
    valid_for = min(valid_for, VALID_FOR)
    challenge = create_challenge_v1(
        ChallengeOptionsV1(
            hmac_key=_key(),
            max_number=settings.ALTCHA_MAX_NUMBER,
            expires=timezone.now() + valid_for,  # steckt im Salt und ist damit mitsigniert
        )
    )
    return challenge.to_dict()  # geht so als JSON an das Widget


def verify(payload: str | None) -> None:
    key = _key()
    if not payload:
        raise AltchaInvalid()
    try:
        ok, _reason = verify_solution_v1(payload, key, check_expires=True)
        signature = PayloadV1.from_base64(payload).signature
    except Exception:  # kein Base64, kein JSON, fehlende Felder: Eingabe aus dem Netz
        raise AltchaInvalid() from None
    if not ok:
        raise AltchaInvalid()
    # Erst NACH der Prüfung merken, sonst füllt jeder Müll-Payload den Cache.
    # cache.add ist atomar (Redis: SET NX): Von zwei gleichzeitigen Requests mit derselben Lösung
    # gewinnt genau einer. "get, dann set" hätte hier eine Lücke.
    # TTL = VALID_FOR = höchstens erlaubte Gültigkeit der Aufgabe (new_challenge kappt darauf): Danach
    # lehnt schon check_expires ab, der Eintrag darf verfallen.
    if not cache.add(f"altcha:{signature}", 1, int(VALID_FOR.total_seconds())):
        raise AltchaInvalid()


def require_altcha_if_new(user_is_established: bool, header_value: str | None) -> None:
    """Für Schreibwege eingeloggter User (z. B. Header X-Altcha): Wer schon länger dabei ist,
    muss nicht rechnen. Die Registrierung selbst ruft verify() immer auf."""
    if not user_is_established:
        verify(header_value)


# ------------------------------------------------------------------------------------------- Demo
if __name__ == "__main__":

    def solve(challenge: dict) -> str:
        """Das, was im Browser das Widget tut."""
        solution = solve_challenge_v1(
            challenge["challenge"], salt=challenge["salt"], algorithm=challenge["algorithm"],
            max_number=challenge["maxNumber"],
        )
        return PayloadV1(
            algorithm=challenge["algorithm"], challenge=challenge["challenge"], number=solution.number,
            salt=challenge["salt"], signature=challenge["signature"],
        ).to_base64()

    def rejected(payload) -> bool:
        try:
            verify(payload)
        except AltchaInvalid:
            return True
        return False

    payload = solve(new_challenge())
    assert not rejected(payload)  # erste Verwendung gilt
    assert rejected(payload)  # dieselbe Lösung noch einmal: abgelehnt
    assert not rejected(solve(new_challenge()))  # neue Aufgabe, neue Lösung

    assert rejected(None) and rejected("") and rejected("kein-base64!!") and rejected("e30=")

    wrong = new_challenge()
    forged = PayloadV1(algorithm=wrong["algorithm"], challenge=wrong["challenge"], number=settings.ALTCHA_MAX_NUMBER + 1,
                       salt=wrong["salt"], signature=wrong["signature"]).to_base64()
    assert rejected(forged)  # falsche Zahl

    assert rejected(solve(new_challenge(valid_for=timedelta(seconds=-1))))  # abgelaufen

    require_altcha_if_new(True, None)  # etabliertes Konto: keine Aufgabe nötig
    try:
        require_altcha_if_new(False, None)
        raise AssertionError("neues Konto ohne Lösung muss scheitern")
    except AltchaInvalid:
        pass

    settings.ALTCHA_HMAC_KEY = ""
    for action in (new_challenge, lambda: verify(payload)):
        try:
            action()
            raise AssertionError("ohne Schlüssel muss alles zu bleiben")
        except AltchaUnavailable:
            pass
    print("ok: Lösung gilt genau einmal; falsch, abgelaufen und ohne Schlüssel wird abgelehnt")
