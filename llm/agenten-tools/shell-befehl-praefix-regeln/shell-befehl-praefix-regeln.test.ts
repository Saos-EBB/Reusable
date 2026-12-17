// Prüft shell-befehl-praefix-regeln.ts mit einer Tabelle aus Befehlen und Erwartungen.
// Starten: node --test shell-befehl-praefix-regeln.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { immerErlauben, praefix, pruefe, type Ergebnis, type Regeln } from './shell-befehl-praefix-regeln.ts';

// Beispielregeln für die Prüfung, keine Empfehlung.
const regeln: Regeln = {
  erlaubt: [['git', 'status'], ['git', 'push'], ['git', 'log'], ['npm', 'run', 'test'], ['ls'], ['echo'], ['rm']],
  verboten: [
    { praefix: ['rm'] },
    { praefix: ['git', 'push'], schalter: ['--force', '-f', '--force-with-lease'] },
    { praefix: ['git', 'clean'] },
  ],
};

const tabelle: [string, Ergebnis][] = [
  // erlaubt per Regel, Argumente nach dem Präfix frei
  ['git status', 'erlaubt'],
  ['git status --short', 'erlaubt'],
  ["git log --format='%h %s'", 'erlaubt'],
  ['git log "--grep=fix bug"', 'erlaubt'],
  ['npm run test', 'erlaubt'],
  ['  ls   -la  src ', 'erlaubt'],
  ['git push origin main', 'erlaubt'],
  // Verbot schlägt Erlaubt-Regel
  ['git push --force', 'verboten'],
  ['git push origin main --force', 'verboten'],
  ['git push -f', 'verboten'],
  ['git push -uf origin main', 'verboten'],
  ['git push --force-with-lease=main', 'verboten'],
  ['rm x', 'verboten'],
  ['rm -rf build', 'verboten'],
  ['git clean -fdx', 'verboten'],
  // kein einfacher Befehl → Rückfrage
  ['git status; rm -rf ~', 'rueckfrage'],
  ['git status && rm x', 'rueckfrage'],
  ['git status || true', 'rueckfrage'],
  ['git log | head', 'rueckfrage'],
  ['git status > out.txt', 'rueckfrage'],
  ['git status &', 'rueckfrage'],
  ['echo $(id)', 'rueckfrage'],
  ['echo `id`', 'rueckfrage'],
  ['echo "$HOME"', 'rueckfrage'],
  ['echo $HOME', 'rueckfrage'],
  ['ls *.ts', 'rueckfrage'],
  ['ls ~', 'rueckfrage'],
  ['git status\nrm x', 'rueckfrage'],
  ["echo 'offen", 'rueckfrage'],
  ['GIT_SSH_COMMAND=x git push', 'rueckfrage'],
  // Wrapper und Pfad-Programme → Rückfrage, auch wenn das Ziel verboten wäre
  ['env rm x', 'rueckfrage'],
  ['sudo git status', 'rueckfrage'],
  ["bash -c 'git status'", 'rueckfrage'],
  ['xargs rm', 'rueckfrage'],
  ['/usr/bin/git push', 'rueckfrage'],
  // Schalter vor dem Unterbefehl, unbekanntes Präfix
  ['git -C /tmp push', 'rueckfrage'],
  ['git commit -m x', 'rueckfrage'],
];

for (const [befehl, erwartet] of tabelle) {
  test(`${JSON.stringify(befehl)} → ${erwartet}`, () => {
    const r = pruefe(befehl, regeln);
    assert.equal(r.ergebnis, erwartet, r.grund);
  });
}

test('Präfix über die Stelligkeits-Tabelle, längster Eintrag gewinnt', () => {
  const p = (b: string) => { const r = praefix(b); return r.ok ? r.praefix : null; };
  assert.deepEqual(p('git push origin main'), ['git', 'push']);
  assert.deepEqual(p('npm run test -- --watch'), ['npm', 'run', 'test']);
  assert.deepEqual(p('docker compose up -d'), ['docker', 'compose', 'up']);
  assert.deepEqual(p('ls -la'), ['ls']);
  assert.deepEqual(p('git'), ['git']);
  assert.equal(p('git -C /tmp push'), null);
});

test('ohne Regeln ist auch "git status" eine Rückfrage', () => {
  assert.equal(pruefe('git status', { erlaubt: [], verboten: [] }).ergebnis, 'rueckfrage');
});

test('immer erlauben speichert nur das Präfix und schaltet Verbote nie frei', () => {
  assert.deepEqual(immerErlauben('git status --short', regeln), { ok: true, regel: ['git', 'status'] });
  assert.equal(immerErlauben('rm -rf build', regeln).ok, false);
  assert.equal(immerErlauben('git clean -n', regeln).ok, false);
  assert.equal(immerErlauben('env rm x', regeln).ok, false);
  assert.equal(immerErlauben('git status; rm -rf ~', regeln).ok, false);
  // git push ist erlaubbar, git push --force bleibt trotz der neuen Regel verboten.
  const r = immerErlauben('git push origin main', regeln);
  assert.ok(r.ok);
  const mitRegel: Regeln = { ...regeln, erlaubt: [r.regel] };
  assert.equal(pruefe('git push origin main', mitRegel).ergebnis, 'erlaubt');
  assert.equal(pruefe('git push --force', mitRegel).ergebnis, 'verboten');
});
