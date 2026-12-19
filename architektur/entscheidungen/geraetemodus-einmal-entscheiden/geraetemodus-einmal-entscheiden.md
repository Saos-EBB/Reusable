# Desktop- oder Lite-/Mobile-Modus einmal beim Laden entscheiden, bei Wechsel neu laden

```
Wozu:      Eine Seite mit schweren Desktop-Szenen (gepinnte Scroll-Abschnitte, 3D) bekommt für kleine Fenster
           eine eigene leichte Fassung. Welche gebaut wird, entscheidet eine Abfrage beim Laden, nicht jedes
           Modul für sich bei jedem Resize.
Ablauf:    1. Eine Media-Query als Konstante, einmal beim Laden ausgewertet.
           2. Ergebnis als Klasse auf <html> setzen und nur die passende Fassung bauen (dynamischer Import).
           3. Auf "change" der Query die Seite neu laden.
Herkunft:  eigenes Projekt (privat): src/viewport.ts (LITE_QUERY, LITE), src/main.ts;
           eigenes Projekt (privat): src/main.ts (Grenze 1200 px, desktop.ts gegen mobile/app.ts)
Braucht:   nichts (Browser mit matchMedia)
Starten:   node geraetemodus-einmal-entscheiden.ts   (Beispiel daneben, mit nachgebautem matchMedia)
Geprüft:   ja, am 2026-11-15 mit node geraetemodus-einmal-entscheiden.ts (das Beispiel; dieser Text ist
           Erklärung, im Browser nicht geprüft)
```

## Problem

Die Desktop-Fassung misst beim Start (Höhen für gepinnte Abschnitte, Canvas-Größen, 3D-Bühne) und baut ihr DOM
darauf auf. Jedes Modul nachträglich responsiv zu machen hieße: bei jedem Resize alles abreißen und neu messen,
in jedem Modul einzeln. Auf dem Handy kosten die schweren Szenen außerdem jeden Frame.

## Lösung

```ts
export const LITE_QUERY = '(max-width: 900px), (max-height: 760px)';
export const LITE = window.matchMedia(LITE_QUERY).matches;          // einmal, beim Laden

if (LITE) document.documentElement.classList.add('lite');
window.matchMedia(LITE_QUERY).addEventListener('change', () => location.reload());
```

Variante mit zwei getrennten Einstiegen (jede Seite baut ihr eigenes DOM, der Bundler teilt den Code):

```ts
const DESKTOP = matchMedia('(min-width: 1200px)');
document.documentElement.classList.add(DESKTOP.matches ? 'dk' : 'm');
if (DESKTOP.matches) import('./desktop'); else import('./mobile/app');
DESKTOP.addEventListener('change', () => location.reload());
```

Grund laut Kommentar der Quelle: die Scroll-Szenen sind für genau einen Modus gebaut ("Decided once at load (the
scroll scenes are built for one mode), so crossing the breakpoint later reloads the page"); in der zweiten
Quelle: "crossing the line reloads, because each side builds its own DOM".

Fallstricke:

- Die Query enthält auch `max-height`: ein Laptop mit 1280×720 ist breit genug, aber unter der festen
  Überschrift bleibt für gepinnte Szenen zu wenig Höhe.
- CSS-Regeln unter `html.lite` und die Query im Code sind zwei Kopien derselben Grenze. In CSS **nicht** noch
  einmal `@media (max-width: 900px)` schreiben, sondern nur an der Klasse hängen; sonst laufen beide auseinander.
- Der Listener hängt am `change` der Query, nicht an `resize`: er feuert nur beim Überschreiten der Grenze, also
  nicht, wenn auf dem Handy die Adressleiste ein- und ausfährt.
- Teilen sich beide Fassungen ein Stylesheet, brauchen kollidierende Klassennamen ein Präfix (in der Quelle `m-`
  für Mobile). Mobile rechnet dort in px, der Desktop in Container-Einheiten (`cqw`).
- `location.reload()` verwirft Zustand (Scroll-Position, offene Dialoge). Was erhalten bleiben soll, gehört in
  die URL.

## Aufbau

```
Laden ─▶ matchMedia(QUERY).matches ?
           ├─ ja   ─▶ <html class="lite">  ─▶ leichte Fassung bauen
           └─ nein ─▶ <html>               ─▶ Desktop-Fassung bauen (misst einmal)
Später: Query wechselt (Fenster schmal gezogen, Tablet gedreht) ─▶ location.reload() ─▶ von vorn
```

## Wann sinnvoll

- Die beiden Fassungen unterscheiden sich im Aufbau, nicht nur im Layout (anderes DOM, andere Bibliotheken).
- Die schwere Fassung misst beim Start und wäre nur mit viel Aufwand neu aufzubauen.
- Ein Wechsel über die Grenze ist selten (Tablet drehen, Fenster ziehen).

## Wann nicht

- Normale Inhaltsseiten: dafür gibt es responsives CSS, ganz ohne JavaScript.
- Seiten mit Formularen oder Zustand, den ein Reload zerstört.
- Wenn Benutzer das Fenster oft in der Größe ändern (Editor-artige Anwendungen).

## Nachteile

- Ein Reload mitten in der Nutzung ist spürbar und wirft den Zustand weg.
- Zwei Fassungen heißen doppelte Pflege; Inhalte müssen aus einer gemeinsamen Quelle kommen.
- Die Grenze steht in Code und (über die Klasse) in CSS; wer nur eine Seite anpasst, bekommt Mischzustände.
- Ohne JavaScript gibt es keine Klasse: die Grundregeln im CSS müssen allein eine brauchbare Seite ergeben.

## Herkunft

kev.dev `src/viewport.ts` (Kommentar an `LITE_QUERY`), `src/main.ts` (Klasse setzen, Reload);
kevdev-engineering `src/main.ts` (zwei Einstiege per dynamischem Import).
