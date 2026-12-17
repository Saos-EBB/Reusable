/*
 * Shell-Befehl gegen Präfix-Regeln prüfen: nur ein einfacher Befehl, sonst Rückfrage
 *
 * Wozu:      Ein Agent schlägt Shell-Befehle vor ("git status", "npm test"). Wer per Regel
 *            "immer erlauben" sagt, meint genau diesen Befehl, nicht "git status; rm -rf ~"
 *            und nicht "env rm x". Darum wird der Befehl nur angenommen, wenn er sicher genau
 *            ein einfacher Befehl ist; dann zählt nur sein Präfix (Programm plus Unterbefehle).
 *            Alles, was der kleine Tokenizer nicht sicher versteht, geht zur Rückfrage an den
 *            Menschen. Auswertung, nicht Ausführung: Ausgeführt wird hier nichts.
 * Ablauf:    1. zerlegen(): Zeichen für Zeichen in Wörter. Einfache Anführungszeichen sind wörtlich;
 *               in doppelten führen $ ` \ zur Ablehnung. Ungequotet führen | & ; < > ( ) $ ` \ und
 *               Glob-/Sonderzeichen (* ? [ ] { } ~ ! #), Zeilenumbruch und "=" im Programmwort zur
 *               Ablehnung (Pipe, Liste, Umleitung, Ersetzung, Variable, Glob, Zuweisung).
 *            2. Programmwort: mit "/" (z. B. /usr/bin/git, ./x) → Ablehnung; Wrapper, die ihre
 *               Argumente als Befehl starten (env, eval, sudo, bash, xargs, find, ...) → Ablehnung.
 *            3. praefix(): Stelligkeits-Tabelle "git" → 2, "npm run" → 3, ...; der längste passende
 *               Eintrag gewinnt, unbekannte Programme haben 1. Ein Schalter ("-C") innerhalb des
 *               Präfixes → Ablehnung (git -C /x push hätte sonst ein erfundenes Präfix).
 *            4. pruefe(): Ablehnung aus 1–3 → "rueckfrage". Deckt ein Verboten-Eintrag das Präfix
 *               (optional nur mit bestimmtem Schalter, z. B. git push --force / -f) → "verboten".
 *               Gleicht eine Erlaubt-Regel exakt dem Präfix → "erlaubt". Sonst "rueckfrage".
 *               Verboten wird vor Erlaubt geprüft: keine Erlaubt-Regel hebt ein Verbot auf.
 *            5. immerErlauben(): leitet aus einem bestätigten Befehl die Regel ab (nur das Präfix,
 *               Schalter und Argumente bleiben frei) und lehnt ab, wenn ein Verboten-Eintrag ohne
 *               Schalter das Präfix ganz abdeckt (rm, git push --force bleibt immer verboten).
 * Grenzen:   Bewusst kein vollständiger Shell-Parser: lieber zu oft Rückfrage als zu oft erlaubt.
 *            "verboten" gibt es nur für sauber zerlegte Befehle; "git status; rm -rf ~" ist
 *            "rueckfrage", nicht "verboten". Argumente nach dem Präfix sind frei: Eine Erlaubt-Regel
 *            für ein Programm, das über Argumente Code startet (git -c alias..., npm run <script>),
 *            erlaubt diesen Code mit. Ein Force-Push über "+main" erkennt die Schalter-Prüfung nicht.
 *            Welche Programme in Verboten/Wrapper gehören, entscheidet das Projekt; die Listen hier
 *            sind Beispiele.
 * Siehe:     llm/agenten-tools/tool-calling-agent-loop-mit-bestaetigung (hier entscheidet sich, ob ein
 *            Shell-Tool sofort läuft oder als Vorschlag zur Bestätigung geht),
 *            backend/uploads-medien/externe-programme-sicher-starten (Ausführen ohne Shell, Argumente
 *            als Liste), devops/shell-skripte/bash-skript-grundgeruest.
 * Herkunft:  Idee aus ARTEX (BaaRai, AGPL-3.0), nur Idee: intercept/argv.go (Stelligkeits-Tabelle,
 *            nur ein einfacher Befehl), intercept/argv_compound.go (Wrapper erkennen),
 *            intercept/alwaysallow_denylist.go (Liste, die "immer erlauben" nie freischaltet).
 *            Kein Code und keine Formulierung übernommen; ARTEX nutzt einen echten Bash-Parser
 *            (mvdan.cc/sh), hier ein eigener, absichtlich strenger Tokenizer in TypeScript.
 * Braucht:   nichts (Node 22.6+ führt die .ts-Datei direkt aus)
 * Starten:   node --test shell-befehl-praefix-regeln.test.ts
 * Geprüft:   ja, am 2026-12-17 mit node --test shell-befehl-praefix-regeln.test.ts (Node 26.15.0):
 *            Tabelle aus 37 Befehlen mit Erwartung plus 3 Tests (Stelligkeit, ohne Regeln,
 *            immerErlauben), 40/40 grün; tsc 7.0.2 --noEmit --strict ohne Fehler. Nur die Auswertung,
 *            kein Agent und keine echte Shell angebunden
 */

export type Ergebnis = 'erlaubt' | 'rueckfrage' | 'verboten';

export interface Verbot {
  // Präfix-Anfang, z. B. ["rm"] oder ["git", "push"].
  praefix: string[];
  // Leer/fehlt: das ganze Präfix ist verboten. Sonst nur, wenn einer dieser Schalter vorkommt.
  schalter?: string[];
}

export interface Regeln {
  erlaubt: string[][];
  verboten: Verbot[];
}

export interface Pruefung {
  ergebnis: Ergebnis;
  grund: string;
  praefix?: string[];
}

// Wie viele Wörter am Anfang zum Präfix gehören. Schlüssel: Programm bzw. Programm + Unterbefehle.
// Beispielwerte; ein Projekt ergänzt seine Werkzeuge.
const STELLIGKEIT: Record<string, number> = {
  git: 2, npm: 2, pnpm: 2, docker: 2, podman: 2, kubectl: 2, cargo: 2, go: 2,
  'npm run': 3, 'pnpm run': 3, 'git stash': 3, 'git remote': 3, 'docker compose': 3,
  'podman compose': 3, 'kubectl rollout': 3, gh: 3,
};

// Programme, die ihre Argumente (oder einen Schalterwert) selbst als Befehl starten. Ein Präfix
// "env" oder "sudo" sagt nichts darüber, was am Ende läuft. Beispielliste.
const WRAPPER = new Set([
  'env', 'eval', 'exec', 'command', 'builtin', 'source', '.', 'sudo', 'doas', 'su', 'pkexec', 'runuser',
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'xargs', 'parallel', 'nohup', 'timeout', 'nice', 'ionice',
  'time', 'watch', 'setsid', 'stdbuf', 'chroot', 'unshare', 'nsenter', 'flock', 'strace', 'script',
  'find', 'ssh', 'busybox', 'systemd-run',
]);

// Ungequotet nicht erlaubt: Listen/Pipes/Umleitung/Ersetzung/Variablen/Globs/Kommentar/Verlauf.
const META = new Set(['|', '&', ';', '<', '>', '(', ')', '$', '`', '\\', '*', '?', '[', ']', '{', '}', '~', '!', '#', '\n', '\r']);

type Zerlegt = { ok: true; woerter: string[] } | { ok: false; grund: string };

export function zerlegen(befehl: string): Zerlegt {
  const woerter: string[] = [];
  let wort = '';
  let imWort = false;
  let i = 0;
  while (i < befehl.length) {
    const c = befehl[i];
    if (c === ' ' || c === '\t') {
      if (imWort) { woerter.push(wort); wort = ''; imWort = false; }
      i++;
    } else if (c === "'") {
      const ende = befehl.indexOf("'", i + 1);
      if (ende < 0) return { ok: false, grund: 'offenes einfaches Anführungszeichen' };
      wort += befehl.slice(i + 1, ende);
      imWort = true;
      i = ende + 1;
    } else if (c === '"') {
      const ende = befehl.indexOf('"', i + 1);
      if (ende < 0) return { ok: false, grund: 'offenes doppeltes Anführungszeichen' };
      const innen = befehl.slice(i + 1, ende);
      // In doppelten Anführungszeichen wirken $ (Variable, $( )), ` und \ weiter.
      if (/[$`\\]/.test(innen)) return { ok: false, grund: 'Ersetzung oder Escape in doppelten Anführungszeichen' };
      wort += innen;
      imWort = true;
      i = ende + 1;
    } else if (META.has(c)) {
      return { ok: false, grund: `Sonderzeichen ${JSON.stringify(c)} außerhalb von Anführungszeichen` };
    } else if (c === '=' && woerter.length === 0) {
      // "FOO=1 git status" setzt eine Variable für den Befehl (z. B. GIT_SSH_COMMAND).
      return { ok: false, grund: 'Zuweisung vor dem Befehl' };
    } else {
      wort += c;
      imWort = true;
      i++;
    }
  }
  if (imWort) woerter.push(wort);
  if (woerter.length === 0) return { ok: false, grund: 'leerer Befehl' };
  return { ok: true, woerter };
}

type Praefix = { ok: true; praefix: string[]; rest: string[] } | { ok: false; grund: string };

export function praefix(befehl: string): Praefix {
  const z = zerlegen(befehl);
  if (!z.ok) return z;
  const w = z.woerter;
  const programm = w[0];
  if (programm === '' || programm.includes('/')) return { ok: false, grund: `Programm mit Pfad oder leer: ${JSON.stringify(programm)}` };
  if (WRAPPER.has(programm)) return { ok: false, grund: `${programm} startet seine Argumente als Befehl` };

  let n = 1;
  for (let k = w.length; k > 0; k--) {
    const stelligkeit = STELLIGKEIT[w.slice(0, k).join(' ')];
    if (stelligkeit !== undefined) { n = Math.min(stelligkeit, w.length); break; }
  }
  for (const t of w.slice(1, n)) {
    // Ein Schalter vor dem Unterbefehl verschiebt alles ("git -C /x push"): kein Präfix raten.
    if (t === '' || t.startsWith('-')) return { ok: false, grund: `Schalter oder leeres Wort im Präfix: ${JSON.stringify(t)}` };
  }
  return { ok: true, praefix: w.slice(0, n), rest: w.slice(n) };
}

function beginntMit(ganz: string[], anfang: string[]): boolean {
  return anfang.length <= ganz.length && anfang.every((t, i) => t === ganz[i]);
}

// "--force" trifft "--force" und "--force=..."; "-f" trifft auch gebündelt ("-uf").
function hatSchalter(rest: string[], schalter: string): boolean {
  const kurz = /^-[A-Za-z0-9]$/.test(schalter);
  for (const a of rest) {
    if (a === '--') return false; // danach nur noch Argumente
    if (a === schalter || a.startsWith(schalter + '=')) return true;
    if (kurz && /^-[A-Za-z0-9]+$/.test(a) && a.slice(1).includes(schalter[1])) return true;
  }
  return false;
}

function verbotFuer(regeln: Regeln, p: string[], rest: string[]): Verbot | undefined {
  return regeln.verboten.find((v) =>
    beginntMit(p, v.praefix) && (!v.schalter?.length || v.schalter.some((s) => hatSchalter(rest, s))));
}

export function pruefe(befehl: string, regeln: Regeln): Pruefung {
  const p = praefix(befehl);
  if (!p.ok) return { ergebnis: 'rueckfrage', grund: p.grund };
  const v = verbotFuer(regeln, p.praefix, p.rest);
  if (v) return { ergebnis: 'verboten', grund: `Verboten: ${[...v.praefix, ...(v.schalter ?? [])].join(' ')}`, praefix: p.praefix };
  const passt = regeln.erlaubt.some((r) => r.length === p.praefix.length && beginntMit(p.praefix, r));
  if (passt) return { ergebnis: 'erlaubt', grund: `Regel ${p.praefix.join(' ')}`, praefix: p.praefix };
  return { ergebnis: 'rueckfrage', grund: 'keine Regel für dieses Präfix', praefix: p.praefix };
}

// Leitet die Erlaubt-Regel aus einem Befehl ab, den der Mensch mit "immer erlauben" bestätigt hat.
export function immerErlauben(befehl: string, regeln: Regeln): { ok: true; regel: string[] } | { ok: false; grund: string } {
  const p = praefix(befehl);
  if (!p.ok) return { ok: false, grund: `kein Präfix ableitbar: ${p.grund}` };
  const v = regeln.verboten.find((x) => !x.schalter?.length && beginntMit(p.praefix, x.praefix));
  if (v) return { ok: false, grund: `${v.praefix.join(' ')} steht auf der Verboten-Liste` };
  return { ok: true, regel: p.praefix };
}
