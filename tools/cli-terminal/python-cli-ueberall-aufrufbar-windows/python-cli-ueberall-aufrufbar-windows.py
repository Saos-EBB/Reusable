r"""
Python-CLI unter Windows von überall aufrufen: .cmd-Wrapper, Benutzer-PATH, UTF-8-Ausgabe, Kurznamen nach dem Parsen

Wozu:      Ein Werkzeug in einem venv (C:/Tool/venv) soll in jeder PowerShell als "tool ask ... --repo web" laufen,
           ohne venv aktivieren, ohne Admin-Rechte, und darf nicht abstürzen, wenn die Ausgabe umgeleitet wird
           (tool search x > out.txt) und Text mit →, ä oder Emoji enthält.
Ablauf:    1. Wrapper tool.cmd neben dem venv; %~dp0 = Ordner der .cmd, %* = alle Argumente:
                  @echo off
                  "%~dp0venv\Scripts\python.exe" "%~dp0system\manager.py" %*
           2. Ordner einmal in den BENUTZER-PATH (kein Admin; wirkt erst in neu geöffneten Terminals):
                  $p = [Environment]::GetEnvironmentVariable('Path','User')
                  if (($p -split ';') -notcontains 'C:\Tool') {
                      [Environment]::SetEnvironmentVariable('Path', "$p;C:\Tool", 'User') }
           3. Am Anfang von main(): stdout/stderr auf UTF-8 umstellen, wenn sie es nicht sind. Umgeleitet nimmt
              Python unter Windows die ANSI-Codepage (cp1252) und wirft UnicodeEncodeError beim ersten "→".
           4. Kurznamen (web → web-library) aus der Config EINMAL nach parse_args auflösen, in jedem Argument, das
              einen Namen trägt (auch "web:docs/x.md" und Listen). So kennt kein Unterbefehl Aliase.
           5. Aliase beim Laden prüfen: kein Alias gleich einem echten Namen, einem anderen Alias oder "all".
              Fehlermeldungen für unbekannte Namen zählen die Kurznamen mit auf.
Herkunft:  eigenes Projekt (privat): lai.cmd, system/manager.py (main, _resolve_aliases), system/config.py (aliases, repo_names)
Braucht:   nichts (Standardbibliothek), geprüft mit Python 3.12 unter Windows 11
Starten:   python python-cli-ueberall-aufrufbar-windows.py
Geprüft:   ja, am 2026-11-27 mit python python-cli-ueberall-aufrufbar-windows.py; Wrapper und PATH am selben
           Tag in einer frischen PowerShell aus dem Home-Ordner (lai search ... --repo web)
"""
import argparse
import io
import sys

REPOS = {"web-library": {"aliases": ["web", "weblib"]}, "architecture-library": {"aliases": ["arch"]}, "shared": {}}


def utf8_streams() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure") and (stream.encoding or "").lower() not in ("utf-8", "utf8"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def load_aliases(repos: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    for name, rc in repos.items():
        for a in rc.get("aliases") or []:
            if a in repos or a == "all" or out.get(a, name) != name:
                raise ValueError(f"alias {a!r} of {name} clashes with another repository or alias")
            out[a] = name
    return out


def repo_names(repos: dict) -> str:
    return ", ".join(f"{n} ({', '.join(rc['aliases'])})" if rc.get("aliases") else n for n, rc in repos.items())


def resolve_aliases(aliases: dict, args: argparse.Namespace) -> None:
    def name(v):
        return aliases.get(v, v) if isinstance(v, str) else v

    def spec(v):                                   # "web:docs/x.md" -> "web-library:docs/x.md"
        if not isinstance(v, str) or ":" not in v:
            return v
        repo, rest = v.split(":", 1)
        return f"{name(repo)}:{rest}"

    for key in ("repo", "repository", "target"):
        v = getattr(args, key, None)
        if isinstance(v, list):
            setattr(args, key, [name(x) for x in v])
        elif v is not None:
            setattr(args, key, name(v))
    if getattr(args, "document", None):
        args.document = spec(args.document)


def main(argv=None) -> int:
    utf8_streams()
    p = argparse.ArgumentParser(prog="tool")
    sub = p.add_subparsers(dest="cmd", required=True)
    ask = sub.add_parser("ask")
    ask.add_argument("question")
    ask.add_argument("--repo", action="extend", nargs="+")
    summ = sub.add_parser("summary")
    summ.add_argument("document")
    args = p.parse_args(argv)
    resolve_aliases(load_aliases(REPOS), args)
    for r in (args.repo or []) if args.cmd == "ask" else [args.document.split(":")[0]]:
        if r not in REPOS:
            print(f"error: Unknown repository '{r}'. Registered: {repo_names(REPOS)}", file=sys.stderr)
            return 1
    print(f"→ {args.cmd}: {vars(args)}")
    return 0


if __name__ == "__main__":
    # (3) Umgeleitete cp1252-Ausgabe nachstellen: ohne utf8_streams() wäre "→" hier ein UnicodeEncodeError.
    real = sys.stdout
    sys.stdout = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    try:
        assert main(["ask", "wie backup?", "--repo", "web", "arch"]) == 0
        sys.stdout.flush()
        out = sys.stdout.buffer.getvalue().decode("utf-8")
    finally:
        sys.stdout = real
    assert "['web-library', 'architecture-library']" in out and out.startswith("→")

    ns = argparse.Namespace(document="web:docs/einstieg.md", repository="all")
    resolve_aliases(load_aliases(REPOS), ns)
    assert (ns.document, ns.repository) == ("web-library:docs/einstieg.md", "all")

    for bad in ({"a": {"aliases": ["b"]}, "b": {}}, {"a": {"aliases": ["all"]}},
                {"a": {"aliases": ["x"]}, "b": {"aliases": ["x"]}}):
        try:
            load_aliases(bad)
            raise AssertionError(bad)
        except ValueError:
            pass
    assert repo_names(REPOS) == "web-library (web, weblib), architecture-library (arch), shared"
    print("ok")
