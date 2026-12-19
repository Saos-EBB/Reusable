#!/usr/bin/env python3
# Baut stoebern.html: eine einzelne, offline lesbare HTML-Seite zum Stöbern durch alle Snippets.
# Liest die Liste aus docs/index.md (## Bereich, ### Thema, - [Titel](pfad/) `sprachen` – Beschreibung) und bettet
# alle Textdateien der Snippet-Ordner ein (git ls-files, je Datei höchstens 300 KB). Vorlage: vorlage.html daneben.
# Aufruf im Repo: python3 tools/stoebern/bauen.py . stoebern.html   (stoebern.html ist in .gitignore)
import json, os, re, subprocess, sys

repo, aus = sys.argv[1], sys.argv[2]
readme = open(os.path.join(repo, 'docs', 'index.md'), encoding='utf-8').read().split('\n')
dateien = subprocess.run(['git', '-C', repo, 'ls-files'], capture_output=True, text=True).stdout.split('\n')
stand = subprocess.run(['git', '-C', repo, 'log', '-1', '--format=%h %cs'], capture_output=True, text=True).stdout.strip()

kat = []          # [{id, name, subs:[{name, items:[...]}]}]
eintrag = re.compile(r'^- \[(.+?)\]\(([^)]+?)/?\)\s*((?:`[^`]*`\s*)*)[–-]\s*(.*)$')
for z in readme:
    m = re.match(r'^## (.+?)(?: \(`([^`]+)/?`\))?$', z)
    if m:
        kat.append({'name': m.group(1), 'ordner': (m.group(2) or '').strip('/'), 'subs': []}); continue
    m = re.match(r'^### (.+)$', z)
    if m and kat:
        kat[-1]['subs'].append({'name': m.group(1), 'items': []}); continue
    m = eintrag.match(z)
    if m and kat and kat[-1]['subs']:
        pfad = m.group(2).removeprefix('../').strip('/')
        kat[-1]['subs'][-1]['items'].append({'t': m.group(1), 'p': pfad, 'l': (m.group(3) or '').replace('`', ' ').split(), 'd': m.group(4)})

TEXT = {'ts','py','java','cpp','sql','cs','html','css','tsx','sh','js','md','yml','yaml','conf','mjs','cjs','json','txt','toml','go','rs','lua','h','hpp','c','kt','xml','gradle','properties','ini','dockerfile','env','example','svg','vue','jsx','scss','mts','nix','qml','gd','csv'}
inhalt = {}
for item in (i for k in kat for s in k['subs'] for i in s['items']):
    fs = []
    for f in dateien:
        if f.startswith(item['p'] + '/'):
            name = f[len(item['p']) + 1:]
            ext = name.rsplit('.', 1)[-1].lower() if '.' in name else name.lower()
            pfad = os.path.join(repo, f)
            if ext not in TEXT and not name.lower().startswith(('dockerfile', 'makefile')):
                fs.append({'n': name, 'x': 'binär, nicht eingebettet'}); continue
            if os.path.getsize(pfad) > 300_000:
                fs.append({'n': name, 'x': 'zu groß zum Einbetten'}); continue
            try:
                fs.append({'n': name, 'c': open(pfad, encoding='utf-8').read()})
            except UnicodeDecodeError:
                fs.append({'n': name, 'x': 'kein UTF-8'})
    fs.sort(key=lambda f: (f['n'].count('/'), not f['n'].split('/')[-1].startswith(item['p'].split('/')[-1]), f['n']))
    inhalt[item['p']] = fs

daten = json.dumps({'kat': kat, 'dateien': inhalt, 'stand': stand}, ensure_ascii=False).replace('</', '<\\/')
vorlage = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'vorlage.html'), encoding='utf-8').read()
open(aus, 'w', encoding='utf-8').write(vorlage.replace('/*DATEN*/null', daten))
n = sum(len(s['items']) for k in kat for s in k['subs'])
print(f'{n} Snippets, {sum(len(v) for v in inhalt.values())} Dateien, {os.path.getsize(aus)/1e6:.1f} MB -> {aus}')
