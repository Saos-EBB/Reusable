"""
"Goo"-Effekt: Kleckse verschmelzen per Weichzeichnen und Alpha-Schwelle

Wozu:      Benachbarte Farbkleckse sollen wie Flüssigkeit zusammenfließen (Metaballs), ohne Shader und ohne
           Abstandsfeld pro Pixel. Der Trick kommt aus der Bildbearbeitung: weichzeichnen, dann den Kontrast
           des Alphakanals hochziehen.
Ablauf:    1. Kreise auf eine verkleinerte, transparente Offscreen-Fläche zeichnen (ein Viertel der Auflösung).
           2. Weichzeichnen durch zweimal `smoothscale`: auf die Hälfte und wieder zurück.
              Zwischen nahen Kreisen entsteht dabei eine halbtransparente Brücke.
           3. Alphakanal hart nachziehen: alpha = (alpha - Schwelle) * Kontrast, auf 0..255 begrenzt.
              Schwache Ränder verschwinden, die Brücke wird deckend: die Kleckse sind verschmolzen.
           4. Ergebnis auf Bildschirmgröße hochskalieren und über den Hintergrund legen.
           5. Ein- und Ausblenden über Easing-Kurven, abhängig vom Alter des Kleckses.
Herkunft:  eigenes Projekt (privat)/tools/eigenes Projekt (privat): visuals.py (Z. 1-180)
Braucht:   pygame 2.6, numpy 2.x (numpy ist optional: ohne bleibt es beim reinen Weichzeichner).
Starten:   pip install pygame numpy
           python3 pygame-metaball-effekt-ohne-shader.py            Fenster; Maus bewegen erzeugt Kleckse, Tab wechselt den Stil
           python3 pygame-metaball-effekt-ohne-shader.py --selftest ohne Fenster, nur die Assertions
Geprüft:   ja, am 2026-11-16 mit python3 pygame-metaball-effekt-ohne-shader.py --selftest (pygame 2.6.1, numpy 2.5.5,
           SDL-Dummy-Treiber); das Fenster selbst wurde nicht geöffnet
"""
import math
import os
import random
import sys

import pygame
import pygame.gfxdraw

try:
    import numpy
except ImportError:  # der Effekt läuft dann weiter, nur diffuser
    numpy = None

BACKGROUND = (10, 10, 18)
GOO_SCALE = 4          # Goo rechnet auf einem Viertel der Auflösung: 1/16 der Pixel, und die Unschärfe wird gratis größer
GOO_THRESHOLD = 90     # Alpha darunter fällt weg
GOO_CONTRAST = 4       # so steil wird die Kante; höher = härter
ORB_TEMPLATE_SIZE = 192


def ease_out(t: float) -> float:
    """Schnell los, weich ankommen (kubisch). t und Ergebnis in 0..1."""
    return 1.0 - (1.0 - t) ** 3


class Blob:
    """Ein Klecks. Alle Werte werden beim Erzeugen festgelegt, danach zählt nur noch das Alter."""

    def __init__(self, x: float, y: float, radius: float, color: tuple[int, int, int], life: float = 2.0,
                 velocity: tuple[float, float] = (0.0, 0.0)) -> None:
        self.x, self.y, self.r, self.color, self.life = x, y, radius, color, life
        self.vx, self.vy = velocity          # Pixel pro SEKUNDE
        self.age = 0.0
        self._orb: pygame.Surface | None = None

    @property
    def t(self) -> float:
        return min(1.0, self.age / self.life)

    @property
    def dead(self) -> bool:
        return self.age >= self.life

    def update(self, dt: float) -> None:
        self.age += dt
        # Mit dt multiplizieren. Das Original bewegte pro Frame und lief damit auf einem 144-Hz-Bildschirm
        # mehr als doppelt so schnell wie bei 60 Hz.
        self.x += self.vx * dt
        self.y += self.vy * dt

    def orb_surface(self) -> pygame.Surface:
        """Eingefärbte Kopie der Vorlage, einmal je Klecks. Pro Frame wird dann nur noch skaliert."""
        if self._orb is None:
            size = max(4, min(ORB_TEMPLATE_SIZE, int(self.r * 2.4)))
            surf = pygame.transform.smoothscale(orb_template(), (size, size))
            # MULT färbt ein: Weiß der Vorlage mal Farbe = Farbe, der Alpha-Verlauf bleibt (mal 255/255).
            surf.fill((*self.color, 255), special_flags=pygame.BLEND_RGBA_MULT)
            self._orb = surf
        return self._orb


_orb_template: pygame.Surface | None = None


def orb_template() -> pygame.Surface:
    """Weißer radialer Verlauf, Mitte deckend, Rand transparent. Einmal berechnet, dann für jeden Klecks skaliert:
    den Verlauf für jeden Klecks neu zu zeichnen (96 Kreise) wäre der teuerste Teil des ganzen Frames."""
    global _orb_template
    if _orb_template is None:
        size = ORB_TEMPLATE_SIZE
        surf = pygame.Surface((size, size), pygame.SRCALPHA)
        center = size // 2
        for radius in range(center, 0, -1):   # von außen nach innen: jeder kleinere Kreis übermalt die Mitte
            alpha = int(255 * (1.0 - radius / center) ** 1.6)
            pygame.draw.circle(surf, (255, 255, 255, alpha), (center, center), radius)
        _orb_template = surf
    return _orb_template


def draw_orbs(screen: pygame.Surface, blobs: list[Blob]) -> None:
    """Vergleichsstil ohne Verschmelzen: weiche Lichtkugeln, die sich nur überlagern."""
    for blob in blobs:
        t = blob.t
        # Zwei Kurven aneinander: schnelles Einblenden im ersten Fünftel, langes Ausblenden danach.
        alpha = (t / 0.2) ** 2 * 0.9 if t < 0.2 else 0.9 * (1.0 - ((t - 0.2) / 0.8) ** 3)
        rr = int(blob.r * (0.7 + ease_out(t) * 0.5))
        value = int(alpha * 255)
        if rr < 2 or value <= 1:
            continue
        surf = pygame.transform.scale(blob.orb_surface(), (rr * 2, rr * 2))
        surf.set_alpha(value)
        screen.blit(surf, (int(blob.x) - rr, int(blob.y) - rr))


def make_scratch(screen_size: tuple[int, int]) -> pygame.Surface:
    """Die kleine Arbeitsfläche. Einmal anlegen und jeden Frame wiederverwenden."""
    return pygame.Surface((screen_size[0] // GOO_SCALE, screen_size[1] // GOO_SCALE), pygame.SRCALPHA)


def boost_alpha(surf: pygame.Surface) -> bool:
    """Kontrast auf dem Alphakanal. Gibt False zurück, wenn numpy fehlt (dann bleibt das Bild weich)."""
    if numpy is None:
        return False
    # pixels_alpha liefert keinen Abzug, sondern einen direkten Blick in die Surface. Solange dieses Array lebt,
    # ist die Surface GESPERRT und lässt sich weder blitten noch skalieren.
    alpha = pygame.surfarray.pixels_alpha(surf)
    # Erst nach int16 wandeln: uint8 kennt keine negativen Zahlen. 50 - 90 wäre dort 216, und nach "* 4" wäre
    # aus einem fast durchsichtigen Pixel ein deckendes geworden.
    boosted = (alpha.astype(numpy.int16) - GOO_THRESHOLD) * GOO_CONTRAST
    alpha[:] = numpy.clip(boosted, 0, 255).astype(numpy.uint8)   # [:] schreibt in die Surface zurück
    del alpha  # Sperre lösen, bevor die Surface wieder benutzt wird
    return True


def render_goo(blobs: list[Blob], scratch: pygame.Surface, boost: bool = True) -> pygame.Surface:
    """Schritte 1 bis 3: liefert die kleine, fertig verschmolzene Fläche."""
    scratch.fill((0, 0, 0, 0))
    sw, sh = scratch.get_size()
    for blob in blobs:
        t = blob.t
        alpha = int(ease_out(1.0 - t) * 0.9 * 255)
        rr = int(blob.r * (0.7 + ease_out(t) * 0.5)) // GOO_SCALE
        if rr < 1 or alpha <= 1:
            continue
        pygame.gfxdraw.filled_circle(scratch, int(blob.x) // GOO_SCALE, int(blob.y) // GOO_SCALE, rr, (*blob.color, alpha))
    # Weichzeichner ohne Filterbibliothek: beim Verkleinern mittelt smoothscale Nachbarpixel, beim Vergrößern
    # interpoliert es. Zusammen ergibt das eine Unschärfe von wenigen Pixeln.
    blurred = pygame.transform.smoothscale(pygame.transform.smoothscale(scratch, (sw // 2, sh // 2)), (sw, sh))
    if boost:
        boost_alpha(blurred)
    return blurred


def draw_goo(screen: pygame.Surface, blobs: list[Blob], scratch: pygame.Surface) -> None:
    # Das Hochskalieren glättet die harte Kante der kleinen Fläche wieder: scharf, aber nicht pixelig.
    screen.blit(pygame.transform.smoothscale(render_goo(blobs, scratch), screen.get_size()), (0, 0))


# ---- Demo ------------------------------------------------------------------------------------------------------------

def selftest() -> None:
    size = (480, 320)
    screen = pygame.Surface(size, pygame.SRCALPHA)
    scratch = make_scratch(size)
    # Zwei Kleckse nebeneinander mit einer schmalen Lücke (Radien 42 = 0,7 * 60, Mitten 88 Pixel auseinander).
    pair = [Blob(196, 160, 60, (255, 60, 170)), Blob(284, 160, 60, (0, 229, 255))]
    gap = (240 // GOO_SCALE, 160 // GOO_SCALE)

    sharp = pygame.Surface(scratch.get_size(), pygame.SRCALPHA)
    for b in pair:
        pygame.gfxdraw.filled_circle(sharp, int(b.x) // GOO_SCALE, int(b.y) // GOO_SCALE, int(b.r * 0.7) // GOO_SCALE, (*b.color, 229))
    assert sharp.get_at(gap).a == 0, "ohne Effekt ist zwischen den Kreisen eine Lücke"

    soft = render_goo(pair, scratch, boost=False)
    bridge = soft.get_at(gap).a
    assert GOO_THRESHOLD < bridge < 229, f"Weichzeichnen legt eine halbtransparente Brücke in die Lücke ({bridge})"

    goo = render_goo(pair, scratch)
    assert not goo.get_locked(), "Surface ist nach boost_alpha wieder frei"
    if numpy is None:
        print("OK (ohne numpy: nur Weichzeichner geprüft)")
        return
    merged = goo.get_at(gap).a
    assert merged > 200 and merged > bridge, f"nach der Schwelle ist die Brücke so deckend wie die Kleckse: verschmolzen ({merged})"
    # Weit weg von beiden Klecksen bleibt es leer, und die Kante ist hart: kaum halbtransparente Pixel.
    assert goo.get_at((5, 5)).a == 0
    def partial(surf: pygame.Surface) -> int:
        a = pygame.surfarray.array_alpha(surf)   # array_alpha kopiert und sperrt nichts
        return int(((a > 20) & (a < 235)).sum())
    assert partial(goo) < partial(soft) * 0.5, f"Kante ist härter als vorher ({partial(goo)} statt {partial(soft)} weiche Pixel)"

    # Weit auseinander verschmilzt nichts.
    far = render_goo([Blob(100, 160, 60, (255, 255, 255)), Blob(380, 160, 60, (255, 255, 255))], scratch)
    assert far.get_at(gap).a == 0, "entfernte Kleckse bleiben getrennt"

    # int16 ist nötig: dieselbe Rechnung in uint8 läuft über.
    weak = numpy.array([50], dtype=numpy.uint8)
    assert int(((weak - numpy.uint8(GOO_THRESHOLD)) * numpy.uint8(GOO_CONTRAST))[0]) > 0, "uint8 läuft über"
    assert int(numpy.clip((weak.astype(numpy.int16) - GOO_THRESHOLD) * GOO_CONTRAST, 0, 255)[0]) == 0, "int16 nicht"

    # Lebenslauf: ein Klecks blendet aus und ist am Ende tot; die Bewegung hängt an dt, nicht an der Bildrate.
    a, b = Blob(0, 0, 60, (255, 255, 255), life=1.0, velocity=(100, 0)), Blob(0, 0, 60, (255, 255, 255), life=1.0, velocity=(100, 0))
    for _ in range(30):
        a.update(1 / 60)
    for _ in range(72):
        b.update(1 / 144)
    assert abs(a.x - b.x) < 1e-6 and abs(a.x - 50) < 1e-6, "gleiche Strecke bei 60 und 144 Bildern pro Sekunde"
    a.update(0.6)
    assert a.dead and a.t == 1.0

    # Beide Stile zeichnen ohne Fehler auf eine Fläche in Bildschirmgröße; die Vorlage entsteht nur einmal.
    draw_goo(screen, pair, scratch)
    assert screen.get_at((240, 160)).a > 200
    draw_orbs(screen, pair)
    assert orb_template() is orb_template()
    print(f"OK: Goo-Effekt (Alpha in der Lücke: ohne Effekt 0, weichgezeichnet {bridge}, nach der Schwelle {merged})")


def main() -> None:
    pygame.init()
    screen = pygame.display.set_mode((960, 600))
    pygame.display.set_caption("Goo: Maus bewegen, Tab wechselt den Stil")
    scratch = make_scratch(screen.get_size())
    clock = pygame.time.Clock()
    blobs: list[Blob] = []
    goo = True
    while True:
        dt = clock.tick(60) / 1000.0
        for event in pygame.event.get():
            if event.type == pygame.QUIT or (event.type == pygame.KEYDOWN and event.key == pygame.K_ESCAPE):
                pygame.quit()
                return
            if event.type == pygame.KEYDOWN and event.key == pygame.K_TAB:
                goo = not goo
            if event.type == pygame.MOUSEMOTION:
                color = pygame.Color(0)
                color.hsva = (random.uniform(0, 360), 90, 100, 100)
                angle = random.uniform(0, math.tau)
                blobs.append(Blob(event.pos[0], event.pos[1], random.uniform(30, 70), (color.r, color.g, color.b),
                                  life=random.uniform(1.5, 2.5), velocity=(math.cos(angle) * 40, math.sin(angle) * 40)))
        for blob in blobs:
            blob.update(dt)
        blobs = [b for b in blobs if not b.dead][-150:]   # Obergrenze, damit schnelles Wischen den Frame nicht sprengt
        screen.fill(BACKGROUND)
        if goo:
            draw_goo(screen, blobs, scratch)
        else:
            draw_orbs(screen, blobs)
        pygame.display.flip()


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        os.environ.setdefault("SDL_VIDEODRIVER", "dummy")   # kein Fenster nötig, z. B. auf einem Server
        pygame.init()
        selftest()
        pygame.quit()
    else:
        main()
