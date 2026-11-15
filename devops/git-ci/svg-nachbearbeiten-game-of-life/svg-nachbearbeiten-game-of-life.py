"""
SVG per Python nachbearbeiten: Game of Life auf einem Raster, Commit-Statistik per GraphQL, getippter Text

Wozu:      Ein fertig erzeugtes, animiertes SVG (hier: ein Raster aus Kästchen wie das GitHub-Beitragsraster)
           bekommt nachträglich eine zweite Animation: nach der vorhandenen läuft Conways Game of Life auf
           dem Raster, darunter wird eine Textzeile getippt. Alles ist reines CSS im SVG, denn als <img>
           eingebundene SVGs dürfen weder Skripte ausführen noch fremde Dateien (Schriften) nachladen.
Ablauf:    1. Raster aus dem SVG lesen (Regex auf die <rect>-Elemente), lebende Zellen = gefärbte Kästchen,
              mit einem pro Tag festen Zufall auffüllen.
           2. Game of Life für N Generationen im Voraus berechnen (Ränder verbunden).
           3. Gesamtdauer verlängern und die vorhandenen @keyframes-Prozente umrechnen, damit die alte
              Animation gleich schnell bleibt und danach stehen bleibt.
           4. Pro Zelle eine Keyframe-Folge "Farbe ab Zeitpunkt X" erzeugen (step-end), gleiche Folgen teilen.
           5. Textzeile: Clip-Rechteck wächst in Zeichen-Schritten (steps(n)); Schrift als Base64 einbetten.
           6. Zahlen für den Text: GitHub-GraphQL in Jahresfenstern seit Kontoerstellung aufsummieren.
Herkunft:  Saos-EBB: gol.py (commit_stats, _font_css, typed, process), fonts/
Braucht:   nichts (Python 3.13, nur Standardbibliothek). Für echte Zahlen: GITHUB_TOKEN und
           GITHUB_REPOSITORY_OWNER in der Umgebung (in GitHub Actions vorhanden bzw. durchgereicht).
Starten:   python3 svg-nachbearbeiten-game-of-life.py              (Demo mit Assertions, ohne Netz)
           python3 svg-nachbearbeiten-game-of-life.py dist/*.svg   (Dateien an Ort und Stelle bearbeiten)
Geprüft:   ja, am 2026-11-15 mit `python3 svg-nachbearbeiten-game-of-life.py`; das Demo-SVG zusätzlich in
           Chromium (Playwright) geladen: keine Konsolenfehler, Animationen laufen. Der GraphQL-Abruf lief
           nur gegen eine Attrappe, nicht gegen GitHub.
"""
import base64
import datetime
import json
import os
import random
import re
import sys
import urllib.request
from xml.sax.saxutils import escape

GENS = 40  # Generationen
STEP = 200  # ms pro Generation
HOLD = 1500  # ms Standbild am Ende, bevor die Schleife neu beginnt
DENSITY = 0.3  # Startbild mit Zufallszellen bis zu diesem Anteil auffüllen
PITCH = 16  # Abstand der Kästchen im Raster (12 px Kästchen + 4 px Lücke)
GRAPHQL_URL = "https://api.github.com/graphql"


def pct(ms: float, total: float) -> str:
    """Zeitpunkt als Keyframe-Prozent, ohne überflüssige Nullen (hält das SVG klein)."""
    return f"{ms / total * 100:.3f}".rstrip("0").rstrip(".") + "%"


# ---- Zahlen holen ---------------------------------------------------------------------------------

def year_windows(start: datetime.datetime, end: datetime.datetime):
    """Zerlegt [start, end) in Fenster von höchstens 365 Tagen."""
    frm = start
    while frm < end:
        to = min(frm + datetime.timedelta(days=365), end)
        yield frm, to
        frm = to


def http_post_json(url: str, payload: dict, token: str) -> dict:
    req = urllib.request.Request(url, json.dumps(payload).encode(), {"Authorization": f"bearer {token}"})
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.load(res)


def commit_stats(login: str, token: str, post=http_post_json, now: datetime.datetime | None = None):
    """Commits seit Kontoerstellung: (öffentlich, privat, pro Tag). `post` ist austauschbar (Tests)."""
    def gql(query: str, **variables):
        body = post(GRAPHQL_URL, {"query": query, "variables": variables}, token)
        # GraphQL meldet Fehler mit HTTP 200 im Feld "errors". Ohne diese Prüfung gäbe es unten nur
        # einen nichtssagenden KeyError/TypeError.
        if body.get("errors"):
            raise RuntimeError(body["errors"][0].get("message", "GraphQL error"))
        return body["data"]["user"]

    created = gql("query($l:String!){user(login:$l){createdAt}}", l=login)["createdAt"]
    start = datetime.datetime.fromisoformat(created.replace("Z", "+00:00"))
    now = now or datetime.datetime.now(datetime.timezone.utc)
    public = private = 0
    # contributionsCollection nimmt höchstens ein Jahr pro Abfrage an. Für "seit immer" also in
    # Jahresschritten fragen und summieren.
    for frm, to in year_windows(start, now):
        c = gql(
            "query($l:String!,$f:DateTime!,$t:DateTime!){user(login:$l){contributionsCollection(from:$f,to:$t)"
            "{totalCommitContributions restrictedContributionsCount}}}",
            l=login, f=frm.isoformat(), t=to.isoformat(),
        )["contributionsCollection"]
        public += c["totalCommitContributions"]
        # Beiträge in privaten Repos stecken nicht in totalCommitContributions, sondern nur als Summe hier.
        private += c["restrictedContributionsCount"]
    return public, private, (public + private) / max(1, (now - start).days)


# ---- Game of Life ---------------------------------------------------------------------------------

def life_history(alive: set, width: int, height: int, gens: int) -> list[dict]:
    """Liste von Generationen; jede ist {Zelle: Alter in Generationen}. Ränder sind verbunden (Torus)."""
    age = {p: 1 for p in alive}
    history = [dict(age)]
    for _ in range(gens - 1):
        nxt = {}
        for x in range(width):
            for y in range(height):
                n = sum(((x + dx) % width, (y + dy) % height) in age
                        for dx in (-1, 0, 1) for dy in (-1, 0, 1) if dx or dy)
                if n == 3 or (n == 2 and (x, y) in age):
                    nxt[(x, y)] = age.get((x, y), 0) + 1
        age = nxt
        history.append(dict(age))
    return history


def life_layer(cells: dict, history: list[dict], start_ms: int, total_ms: int):
    """CSS + <rect>-Elemente: ein Kästchen pro Zelle, das zu festen Zeitpunkten die Farbe wechselt."""
    # step-end: Die Farbe springt am Keyframe um, statt zwischen zwei Farben zu überblenden.
    css = [f".g{{width:12px;height:12px;fill:transparent;animation:none {total_ms}ms step-end infinite}}"]
    rects, names = [], {}
    for p, (x, y) in cells.items():
        stops, prev = ["0%{fill:transparent}"], "transparent"
        for i, gen in enumerate(history):
            a = gen.get(p, 0)
            color = f"var(--c{max(1, 5 - a)})" if a else "transparent"  # neu geboren = kräftig, verblasst
            if color != prev:  # nur Wechsel aufschreiben, nicht jede Generation
                stops.append(f"{pct(start_ms + i * STEP, total_ms)}{{fill:{color}}}")
                prev = color
        if len(stops) == 1:
            continue  # Zelle lebt nie: kein Element nötig
        body = "".join(stops) + "100%{fill:transparent}"
        # Viele Zellen haben denselben Verlauf (z. B. "stirbt nach Generation 1"). Gleiche Verläufe
        # teilen sich eine @keyframes-Regel, sonst wächst die Datei auf ein Vielfaches.
        if body not in names:
            names[body] = f"g{len(names):x}"
            css.append(f"@keyframes {names[body]}{{{body}}}.g.{names[body]}{{animation-name:{names[body]}}}")
        rects.append(f'<rect class="g {names[body]}" x="{x}" y="{y}" rx="2"/>')
    return "".join(css), "".join(rects)


# ---- vorhandene Animation strecken ------------------------------------------------------------------

def rescale_keyframes(svg: str, k: float) -> str:
    """Multipliziert alle Keyframe-Prozente mit k (< 1) und hält den letzten Zustand bis 100 %.

    Wird nur die Dauer verlängert, läuft die alte Animation langsamer, weil Keyframes Anteile der
    Dauer sind. Mit k = alte Dauer / neue Dauer bleibt sie gleich schnell und endet bei k * 100 %.
    """
    def one(m: re.Match) -> str:
        out, top, top_i = [], -1.0, 0
        for i, (sel, body) in enumerate(re.findall(r"([\d.%,]+)\{([^}]*)\}", m.group(2))):
            values = [float(v) * k for v in sel.rstrip("%").split("%,")]
            if max(values) > top:
                top, top_i = max(values), i
            out.append([",".join(pct(v, 100) for v in values), body])
        out[top_i][0] += ",100%"  # ohne das spränge die Eigenschaft nach dem letzten Keyframe zurück
        return "@keyframes " + m.group(1) + "{" + "".join(f"{s}{{{b}}}" for s, b in out) + "}"

    return re.sub(r"@keyframes (\w+)\{((?:[\d.%,]+\{[^}]*\})+)\}", one, svg)


# ---- getippter Text ---------------------------------------------------------------------------------

TYPE, DELETE, PAUSE = 55, 25, 2500  # ms pro getipptem Zeichen, pro gelöschtem Zeichen, Standzeit


def typed_line(text: str, center_x: float, y: float, size: int):
    """Eine Zeile, die getippt, gehalten und wieder gelöscht wird. Gibt (css, svg, Zyklus in ms) zurück."""
    n = len(text)
    # Breite ausrechnen statt messen: geht nur mit Festbreitenschrift (JetBrains Mono: 0.6 em pro
    # Zeichen). Deshalb muss die Schrift eingebettet sein, sonst stimmt die Breite beim Betrachter nicht.
    width = n * size * 0.6
    x0 = center_x - width / 2
    typed_at, delete_at = n * TYPE, n * TYPE + PAUSE
    cycle = delete_at + n * DELETE + 300
    p = lambda ms: pct(ms, cycle)
    # Der Text ist immer ganz da; sichtbar ist nur, was das Clip-Rechteck freigibt. steps(n) lässt es in
    # n gleichen Sprüngen wachsen, also Zeichen für Zeichen. transform-box:fill-box ist nötig, damit
    # scaleX vom linken Rand des Rechtecks ausgeht und nicht vom Ursprung des SVG.
    css = (
        ".tt{font-family:emb,ui-monospace,monospace;fill:var(--c4);white-space:pre}"
        f".tc{{transform-box:fill-box;transform-origin:0 0;animation:tc {cycle}ms infinite}}"
        f"@keyframes tc{{0%{{transform:scaleX(0);animation-timing-function:steps({n},end)}}"
        f"{p(typed_at)},{p(delete_at)}{{transform:scaleX(1);animation-timing-function:steps({n},end)}}"
        f"{p(delete_at + n * DELETE)},100%{{transform:scaleX(0)}}}}"
    )
    svg = (
        f'<clipPath id="tp"><rect class="tc" x="{x0:.1f}" y="{y - size}" width="{width:.1f}" height="{size + 4}"/></clipPath>'
        # escape(): Text mit & oder < würde das SVG sonst ungültig machen.
        f'<text class="tt" font-size="{size}" x="{x0:.1f}" y="{y}" clip-path="url(#tp)">{escape(text)}</text>'
    )
    return css, svg, cycle


def font_css(parts: dict[str, tuple[str, str]]) -> str:
    """@font-face-Regeln mit Base64-Daten. parts: {Name: (Pfad zur .woff2, unicode-range)}.

    Die Schrift liegt wie bei Webfont-Paketen in Teilen vor (latin, latin-ext, cyrillic ...). Jeder Teil
    bekommt seinen unicode-range, damit der Browser pro Zeichen den richtigen Teil nimmt. Alle Teile
    heißen gleich (font-family:emb). Die Bereiche stehen in der CSS-Datei des Schriftpakets.
    """
    css = ""
    for path, unicode_range in parts.values():
        with open(path, "rb") as f:
            data = base64.b64encode(f.read()).decode()
        css += (f"@font-face{{font-family:emb;src:url(data:font/woff2;base64,{data}) format('woff2');"
                f"unicode-range:{unicode_range}}}")
    return css


# ---- alles zusammen ---------------------------------------------------------------------------------

def process(svg: str, text: str | None = None, today: datetime.date | None = None, fonts: str = "") -> str:
    # Raster lesen. Erwartet <rect class="c" ...> (leer) bzw. <rect class="c on" ...> (gefärbt).
    # Regex statt XML-Parser: Das SVG stammt aus einer bekannten Quelle mit festem Aufbau, und der
    # Rest der Datei soll Zeichen für Zeichen unverändert bleiben.
    cells, alive = {}, set()
    for cls, x, y in re.findall(r'<rect class="c( on)?" x="(\d+)" y="(\d+)"', svg):
        p = (int(x) // PITCH, int(y) // PITCH)
        cells[p] = (x, y)
        if cls:
            alive.add(p)
    width = max(c for c, _ in cells) + 1
    height = max(r for _, r in cells) + 1

    # Zufall mit dem Datum als Startwert: innerhalb eines Tages ergibt jeder Lauf dasselbe Spiel, und
    # die helle und die dunkle Datei zeigen dasselbe. Am nächsten Tag ein anderes.
    rng = random.Random((today or datetime.date.today()).isoformat())
    empty = sorted(p for p in cells if p not in alive)
    rng.shuffle(empty)
    alive |= set(empty[: max(0, int(DENSITY * len(cells)) - len(alive))])
    history = life_history(alive, width, height, GENS)

    # Die erste Zeitangabe im SVG ist die Dauer der vorhandenen Animation.
    old = int(re.search(r"(\d+)ms", svg).group(1))
    total = old + GENS * STEP + HOLD
    svg = rescale_keyframes(svg.replace(f"{old}ms", f"{total}ms"), old / total)

    css, rects = life_layer(cells, history, old, total)
    extra = ""
    if text:
        text_y = height * PITCH + 18
        t_css, extra, _ = typed_line(text, width * PITCH / 2, text_y, 13)
        css += t_css
        # Platz für die Zeile schaffen: viewBox und height nach unten erweitern.
        svg = re.sub(r'viewBox="0 0 (\d+) \d+" width="(\d+)" height="\d+"',
                     lambda m: f'viewBox="0 0 {m.group(1)} {text_y + 8}" width="{m.group(2)}" height="{text_y + 8}"',
                     svg, count=1)
    svg = svg.replace("</style>", css + fonts + "</style>", 1)
    return svg.replace("</svg>", rects + extra + "</svg>", 1)


def demo() -> None:
    import xml.etree.ElementTree as ET

    # 1. Jahresfenster und Summierung, mit einer Attrappe statt des Netzes
    calls = []

    def fake_post(url, payload, token):
        calls.append(payload["variables"])
        if "f" not in payload["variables"]:
            return {"data": {"user": {"createdAt": "2023-01-01T00:00:00Z"}}}
        return {"data": {"user": {"contributionsCollection": {
            "totalCommitContributions": 100, "restrictedContributionsCount": 10}}}}

    now = datetime.datetime(2025, 7, 1, tzinfo=datetime.timezone.utc)
    public, private, per_day = commit_stats("someone", "token", fake_post, now)
    assert len(calls) == 1 + 3, calls  # 2,5 Jahre -> 3 Fenster
    assert (public, private) == (300, 30) and abs(per_day - 330 / 912) < 1e-9
    assert calls[1]["t"] == calls[2]["f"]  # Fenster schließen lückenlos an
    try:
        commit_stats("x", "t", lambda *a: {"errors": [{"message": "Bad credentials"}]})
        raise AssertionError("Fehler im Feld errors muss auffallen")
    except RuntimeError as e:
        assert "Bad credentials" in str(e)

    # 2. Game of Life: der "Blinker" wechselt zwischen senkrecht und waagrecht
    h = life_history({(2, 1), (2, 2), (2, 3)}, 6, 6, 3)
    assert set(h[1]) == {(1, 2), (2, 2), (3, 2)} and set(h[2]) == set(h[0])
    assert h[2][(2, 2)] == 3 and h[2][(2, 1)] == 1  # Mitte überlebt und altert, Enden sind neu

    # 3. Keyframes umrechnen: 50 % einer 1-s-Animation liegen in 4 s bei 12,5 %
    assert rescale_keyframes("@keyframes a{0%{x:0}50%,80%{x:1}}", 0.25) == "@keyframes a{0%{x:0}12.5%,20%,100%{x:1}}"

    # 4. Ganzes SVG: 10 x 5 Kästchen, drei davon gefärbt, vorhandene Animation 1000 ms
    grid = "".join(
        f'<rect class="c{" on" if (c, r) in {(4, 1), (4, 2), (4, 3)} else ""}" x="{c * PITCH}" y="{r * PITCH}" '
        'width="12" height="12" rx="2"/>'
        for c in range(10) for r in range(5))
    src = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 80" width="160" height="80">'
           "<style>:root{--c1:#ddd6fe;--c2:#a78bfa;--c3:#7c3aed;--c4:#4c1d95}.c{fill:#ebedf0}.c.on{fill:var(--c2)}"
           ".s{animation:s 1000ms linear infinite}@keyframes s{0%{opacity:0}50%{opacity:1}}</style>"
           f'{grid}<circle class="s" cx="8" cy="8" r="4"/></svg>')
    day = datetime.date(2026, 1, 1)
    out = process(src, "[ 330 commits & more ]", day)
    assert out == process(src, "[ 330 commits & more ]", day)  # gleicher Tag, gleiches Ergebnis
    assert out != process(src, "[ 330 commits & more ]", datetime.date(2026, 1, 2))
    root = ET.fromstring(out)  # wohlgeformt, trotz & im Text
    total = 1000 + GENS * STEP + HOLD
    assert f"animation:s {total}ms" in out and "50%{opacity:1}" not in out
    assert root.get("height") == "106"
    life = [e for e in root.iter("{http://www.w3.org/2000/svg}rect") if (e.get("class") or "").startswith("g ")]
    assert 15 <= len(life) <= 50  # mindestens die 30 % Startzellen
    assert len(set(e.get("class") for e in life)) == out.count("@keyframes g")  # geteilte Regeln

    # 5. Schrift einbetten (Attrappen-Datei; es geht um den Aufbau der Regel)
    import tempfile
    with tempfile.NamedTemporaryFile(suffix=".woff2") as f:
        f.write(b"wOF2demo")
        f.flush()
        rule = font_css({"latin": (f.name, "U+0000-00FF"), "cyrillic": (f.name, "U+0400-045F")})
    assert rule.count("@font-face") == 2 and "base64,d09GMmRlbW8=" in rule and "unicode-range:U+0400-045F" in rule

    if os.environ.get("DEMO_OUT"):  # zum Ansehen im Browser
        with open(os.environ["DEMO_OUT"], "w") as f:
            f.write(out)
    print(f"demo ok: {len(life)} animierte Zellen, {out.count('@keyframes g')} Keyframe-Regeln, {len(out)} Zeichen")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        demo()
    else:
        token, login = os.environ.get("GITHUB_TOKEN"), os.environ.get("GITHUB_REPOSITORY_OWNER")
        line = None
        if token and login:  # ohne Token läuft das Skript trotzdem, nur ohne Textzeile
            pub, priv, avg = commit_stats(login, token)
            line = f"[ {pub + priv} commits · {pub} public · {priv} private · Ø {avg:.1f}/day ]"
        for path in sys.argv[1:]:
            with open(path, encoding="utf-8") as f:
                result = process(f.read(), line)
            with open(path, "w", encoding="utf-8") as f:
                f.write(result)
