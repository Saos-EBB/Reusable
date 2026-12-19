"""
Sprachausgabe ohne Ruckeln: TTS im Thread, Ergebnis per Queue, Abspielreihe pro Frame

Wozu:      In einer Spielschleife (60 Bilder/s) darf nichts blockieren. Sprachsynthese braucht aber
           0,2-1 s pro Satz. Hier rechnet ein Thread, die Schleife fragt pro Frame nur kurz nach,
           ob etwas fertig ist, und spielt eine Reihe aus Texten und fertigen Sounds nacheinander ab.
Ablauf:    1. say()/play() leeren die alte Reihe (stop) und legen Texte bzw. Sounds in `queue_items`.
           2. update() läuft einmal pro Frame: fertige Ergebnisse aus der Thread-Queue holen und abspielen;
              wenn gerade nichts rechnet und nichts klingt, das nächste Element der Reihe starten.
           3. Text -> Thread mit Auftragsnummer starten. Sound -> direkt abspielen.
           4. Der Thread legt (Auftragsnummer, WAV-Puffer oder None) in eine queue.Queue.
           5. Ergebnisse mit veralteter Nummer werden verworfen (neuer Ton hat den alten abgebrochen).
           6. busy() ist wahr, solange gerechnet wird, die Reihe nicht leer ist oder etwas klingt.
Herkunft:  eigenes Projekt (privat): ton.py, tiere.py (ordner, person)
Braucht:   Für die Demo nichts (Python 3.13, Attrappen für Synthese und Wiedergabe).
           Echt: pygame 2.x; optional piper-tts mit einem .onnx-Stimmmodell, sonst espeak-ng als Programm.
Starten:   python3 sprachausgabe-mit-thread-und-queue.py
Geprüft:   ja, am 2026-11-16 mit `python3 sprachausgabe-mit-thread-und-queue.py` (Demo mit Attrappen).
           Die Klassen PygamePlayer, piper_synth und der espeak-Zweig sind nicht ausgeführt
           (kein Audiogerät, kein pygame/piper in der Prüfumgebung).
"""

import io
import queue
import shutil
import subprocess
import sys
import threading
import time
import wave


class Speech:
    """Abspielreihe + Hintergrund-Synthese. Alle Methoden werden nur vom Hauptthread gerufen;
    der einzige geteilte Zustand zwischen den Threads ist die queue.Queue (die ist threadsicher)."""

    def __init__(self, player, synth=None, fallback_cmd=None):
        self.player = player              # .play(wav_buffer_or_sound), .is_playing(), .stop()
        self.synth = synth                # Funktion text -> io.BytesIO mit WAV, oder None
        self.fallback_cmd = fallback_cmd  # z. B. ["espeak-ng", "-v", "de"]; der Text wird angehängt
        self.process = None               # laufender Fallback-Prozess
        self.job = 0                      # zählt pro Text hoch; Ergebnisse älterer Aufträge verfallen
        self.computing = False            # Thread für self.job läuft
        self.results = queue.Queue()      # (job, wav-Puffer | None) aus den Threads
        self.queue_items = []             # was noch kommt: str (sprechen) oder fertiger Sound

    def say(self, *parts):
        """Neue Reihe. Ein neuer Ton bricht den laufenden ab (Kinder drücken schnell)."""
        self.stop()
        for part in parts:
            if isinstance(part, str) and self.queue_items and isinstance(self.queue_items[-1], str):
                # Zwei Texte hintereinander zu EINEM Auftrag zusammenziehen: sonst entsteht zwischen
                # ihnen eine hörbare Pause (Rechenzeit des zweiten Auftrags).
                self.queue_items[-1] += " " + part
            else:
                self.queue_items.append(part)

    def update(self):
        """Einmal pro Frame aufrufen. Blockiert nie."""
        while True:
            try:
                job, wav = self.results.get_nowait()   # nicht `while not empty(): get()` - das kann hängen
            except queue.Empty:
                break
            if self.computing and job == self.job:     # sonst: Ergebnis eines abgebrochenen Auftrags
                self.computing = False
                if wav is not None:
                    self.player.play(wav)
        if self.queue_items and not self.computing and not self._sounding():
            item = self.queue_items.pop(0)
            if isinstance(item, str):
                self._speak(item)
            else:
                self.player.play(item)

    def busy(self):
        """True, bis die ganze Reihe durch ist. Damit sperrt das Spiel z. B. die Tasten."""
        return self.computing or bool(self.queue_items) or self._sounding()

    def stop(self):
        """Auch beim Beenden des Programms aufrufen, sonst spricht der Fallback-Prozess weiter."""
        if self.process and self.process.poll() is None:
            self.process.kill()
        self.process = None
        # Einen laufenden Thread kann man nicht abbrechen. Es reicht, sein Ergebnis zu ignorieren:
        # computing = False und die Auftragsnummer sorgen dafür, dass update() es verwirft.
        self.computing = False
        self.queue_items = []
        self.player.stop()

    def _speak(self, text):
        if not text.strip():
            return
        if self.synth:
            self.job += 1
            self.computing = True
            # daemon=True: ein noch rechnender Thread hält das Programm beim Beenden nicht auf.
            threading.Thread(target=self._compute, args=(self.job, text), daemon=True).start()
        elif self.fallback_cmd:
            # Liste statt String, kein shell=True: der Text kann beliebige Zeichen enthalten.
            self.process = subprocess.Popen([*self.fallback_cmd, text],
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _compute(self, job, text):
        """Läuft im Thread. Fasst außer der Queue nichts an."""
        try:
            wav = self.synth(text)
        except Exception as exc:
            # Wichtig: IMMER ein Ergebnis liefern. Ohne diesen Zweig bliebe computing für immer True
            # und busy() würde die Bedienung dauerhaft sperren.
            print(f"TTS-Fehler: {exc}", file=sys.stderr)
            wav = None
        self.results.put((job, wav))

    def _sounding(self):
        return self.player.is_playing() or (self.process is not None and self.process.poll() is None)


# ---------- Echte Bausteine (optional, nur wenn installiert) ----------

def piper_synth(model_path):
    """Liefert eine Funktion text -> WAV-Puffer, oder None wenn Piper/Modell fehlt.
    Das Modell wird EINMAL geladen (dauert gut eine Sekunde), nicht pro Satz."""
    try:
        from piper import PiperVoice          # optionale Abhängigkeit: Import erst hier und abgesichert
    except ImportError:
        return None
    voice = PiperVoice.load(str(model_path))

    def synth(text):
        buffer = io.BytesIO()                 # WAV im Speicher, keine Temp-Datei
        with wave.open(buffer, "wb") as wav:
            voice.synthesize_wav(text, wav)
        buffer.seek(0)                        # zurückspulen, sonst liest der Mixer ab dem Ende
        return buffer
    return synth


class PygamePlayer:
    """Wiedergabe über pygame.mixer. Nur im Hauptthread benutzen."""

    def __init__(self):
        import pygame
        self.pygame = pygame
        pygame.mixer.init()
        self.channel = None

    def play(self, item):
        mixer = self.pygame.mixer
        # WAV-Puffer aus der Synthese: Sound(file=…) nimmt ein dateiartiges Objekt.
        sound = item if isinstance(item, mixer.Sound) else mixer.Sound(file=item)
        self.channel = sound.play()

    def is_playing(self):
        return self.channel is not None and self.channel.get_busy()

    def stop(self):
        self.channel = None
        self.pygame.mixer.stop()


def build_real(model_path):
    """Piper, sonst espeak-ng, sonst stumm."""
    espeak = shutil.which("espeak-ng")
    return Speech(PygamePlayer(), synth=piper_synth(model_path),
                  fallback_cmd=[espeak, "-v", "de", "-s", "140"] if espeak else None)


# ---------- Demo mit Attrappen: zeigt den Ablauf ohne Audiogerät ----------

class FakePlayer:
    """'Spielt' jeden Ton 30 ms lang und merkt sich die Reihenfolge."""

    def __init__(self):
        self.played, self.until = [], 0.0

    def play(self, item):
        self.played.append(item)
        self.until = time.monotonic() + 0.03

    def is_playing(self):
        return time.monotonic() < self.until

    def stop(self):
        self.until = 0.0


def run_frames(speech, max_frames=400):
    """Die 'Spielschleife': misst, wie lange ein update() höchstens dauert."""
    worst = 0.0
    for _ in range(max_frames):
        start = time.monotonic()
        speech.update()
        worst = max(worst, time.monotonic() - start)
        if not speech.busy():
            break
        time.sleep(0.005)
    return worst


if __name__ == "__main__":
    def slow_synth(text):
        if "kaputt" in text:
            raise RuntimeError("Modell streikt")
        time.sleep(0.08)                      # so lange "rechnet" die Stimme
        return f"wav({text})"

    recording = object()                      # steht für einen fertig geladenen Sound (alles außer str)
    player = FakePlayer()
    speech = Speech(player, synth=slow_synth)

    # 1. Zwei Texte + ein fertiger Sound: Texte werden ein Auftrag, Reihenfolge bleibt.
    speech.say("A wie Affe.", "Uh uh.", recording)
    worst = run_frames(speech)
    assert player.played == ["wav(A wie Affe. Uh uh.)", recording], player.played
    assert worst < 0.02, f"update() hat {worst:.3f}s blockiert"

    # 2. Neuer Ton bricht den alten ab: das Ergebnis des ersten Auftrags wird verworfen.
    player.played.clear()
    speech.say("alt")
    speech.update()                           # startet den Thread für "alt"
    speech.say("neu")
    run_frames(speech)
    time.sleep(0.1)
    speech.update()
    assert player.played == ["wav(neu)"], player.played

    # 3. Fehler im Thread: busy() wird trotzdem wieder False, die Reihe läuft weiter.
    player.played.clear()
    speech.say("kaputt", recording)
    run_frames(speech)
    assert not speech.busy() and player.played == [recording], player.played

    speech.stop()
    print("Demo ok")
