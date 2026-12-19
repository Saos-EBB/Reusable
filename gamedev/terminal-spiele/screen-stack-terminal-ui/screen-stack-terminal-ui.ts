/*
 * Terminal-Spiel: Screen-Stack, Tastenbelegung als Daten, Raw-Mode-Eingabe
 *
 * Wozu:      Ein Spiel im Terminal mit Menüs, Unterseiten und "Zurück", ohne dass jeder Bildschirm wissen muss,
 *            von wo er geöffnet wurde, und ohne dass Tastenbelegung und Hilfe-Anzeige auseinanderlaufen.
 * Ablauf:    1. Jeder Bildschirm ist ein Screen mit render() und handleAction(). Sie liegen auf einem Stack.
 *            2. Nur der oberste Screen wird gezeichnet und bekommt Eingaben. Öffnen = push, Zurück = pop.
 *            3. Eine Tabelle bildet Aktionen auf Tastennamen ab. Die Eingabe löst darüber auf, die Hilfe zeigt genau sie an.
 *            4. stdin in den Raw-Mode schalten: jeder Tastendruck kommt sofort, ohne Enter und ohne Echo.
 *            5. Pro Tastendruck: Taste -> Aktion -> aktiver Screen -> Bildschirm löschen und neu zeichnen.
 *            6. Beim Beenden den Raw-Mode zurücksetzen, sonst bleibt das Terminal des Nutzers "kaputt".
 * Herkunft:  eigenes Projekt (privat): PainInTextForm/ui/stack.ts, logik/keymap.ts, main.ts, ui/menu.ts
 * Braucht:   Node 22 (node:readline), sonst nichts.
 * Starten:   node screen-stack-terminal-ui.ts            (im Terminal: spielbar, q beendet)
 *            node screen-stack-terminal-ui.ts < /dev/null (ohne Terminal: läuft die Demo mit Assertions)
 * Geprüft:   ja, am 2026-11-16 mit node screen-stack-terminal-ui.ts < /dev/null (Demo mit Assertions) und tsc --noEmit --strict;
 *            der interaktive Zweig (Raw-Mode) lief in einem Pseudo-Terminal mit eingespielten Tasten (s, Enter, Pfeil, Esc, q)
 */

import { emitKeypressEvents, type Key } from 'node:readline';

// ---------- Tastenbelegung als Daten ----------
// EINZIGE Stelle, an der Tasten stehen. Screens kennen nur Aktionen ("confirm"), nie Tasten ("return").
// Die Namen sind die von Node (key.name im keypress-Ereignis): "up", "return", "escape", Buchstaben klein.
type Action = 'up' | 'down' | 'confirm' | 'back' | 'help' | 'quit';

const KEYMAP: Record<Action, readonly string[]> = {
  up: ['up', 'w'],
  down: ['down', 's'],
  confirm: ['return', 'e'],
  back: ['escape'],
  help: ['h'],
  quit: ['q'],
};

function actionFor(keyName: string): Action | null {
  for (const action of Object.keys(KEYMAP) as Action[]) if (KEYMAP[action].includes(keyName)) return action;
  return null;
}

// ---------- Screen-Stack ----------
// render() liefert Text, statt selbst zu schreiben: so lässt sich jeder Screen ohne Terminal testen.
interface Screen {
  render(): string;
  handleAction(action: Action): void;
}

// Warum ein Stack und kein `currentScreen`-Enum mit switch: ein Screen muss seinen Öffner nicht kennen.
// Die Hilfe kann aus dem Hauptmenü oder mitten aus dem Spiel geöffnet werden, "Zurück" ist in beiden Fällen pop().
class ScreenStack {
  private readonly stack: Screen[] = [];
  push(screen: Screen) { this.stack.push(screen); }
  // Den untersten Screen nie entfernen: sonst gibt es keinen aktiven Screen mehr und der nächste Tastendruck stürzt ab.
  pop() { if (this.stack.length > 1) this.stack.pop(); }
  // Stack leeren und neu anfangen, z. B. nach Spielende zurück ins Hauptmenü, egal wie tief man war.
  reset(screen: Screen) { this.stack.length = 0; this.stack.push(screen); }
  get active(): Screen { return this.stack[this.stack.length - 1]; }
  get depth() { return this.stack.length; }
}

// ---------- Baustein: Auswahlliste mit Umlauf ----------
function createMenu(items: readonly string[]) {
  const menu = {
    selected: 0,
    // `+ items.length` vor dem Modulo: -1 % 3 ist in JavaScript -1, nicht 2.
    up() { menu.selected = (menu.selected - 1 + items.length) % items.length; },
    down() { menu.selected = (menu.selected + 1) % items.length; },
    render: () => items.map((item, i) => `  ${i === menu.selected ? '▸' : ' '} ${item}`).join('\n'),
  };
  return menu;
}

// ---------- Die Screens der Demo ----------
function createApp(quit: () => void) {
  const screens = new ScreenStack();
  let counter = 0;

  // Die Hilfe wird aus KEYMAP erzeugt. Ändert jemand die Belegung, stimmt die Anzeige von selbst.
  const helpScreen: Screen = {
    render: () => ['  Tasten', '', ...(Object.keys(KEYMAP) as Action[]).map(a => `  ${a.padEnd(8)} ${KEYMAP[a].join(' / ')}`)].join('\n'),
    handleAction(action) { if (action === 'back' || action === 'confirm') screens.pop(); },
  };

  const counterScreen: Screen = {
    render: () => `  Zähler: ${counter}\n\n  hoch/runter ändert, Zurück verlässt`,
    handleAction(action) {
      if (action === 'up') counter++;
      if (action === 'down') counter--;
      if (action === 'back') screens.pop();
    },
  };

  const menu = createMenu(['Zähler', 'Hilfe', 'Beenden']);
  const mainScreen: Screen = {
    render: () => `  Hauptmenü\n\n${menu.render()}`,
    handleAction(action) {
      if (action === 'up') menu.up();
      if (action === 'down') menu.down();
      if (action === 'confirm') [() => screens.push(counterScreen), () => screens.push(helpScreen), quit][menu.selected]();
    },
  };
  screens.push(mainScreen);

  // Eine Taste verarbeiten. Globale Aktionen (Beenden, Hilfe) hier, alles andere geht an den aktiven Screen.
  function handleKey(keyName: string | undefined) {
    // key.name fehlt bei manchen Tasten (Satzzeichen, Umlaute): nicht blind in actionFor stecken.
    const action = keyName ? actionFor(keyName) : null;
    if (action === 'quit') return quit();
    if (action === 'help' && screens.active !== helpScreen) return screens.push(helpScreen);
    if (action) screens.active.handleAction(action);
  }

  return { screens, handleKey, counter: () => counter };
}

// ---------- Terminal-Anbindung ----------
function runInteractive() {
  const app = createApp(() => process.exit(0));
  // \x1b[2J löscht den Bildschirm, \x1b[H setzt den Cursor nach oben links. Ohne das zweite steht der neue Inhalt
  // unter dem alten Cursor-Stand und wandert nach unten.
  const draw = () => process.stdout.write('\x1b[2J\x1b[H' + app.screens.active.render() + '\n');

  // 'exit' läuft bei process.exit() UND bei einem Absturz. Nur hier zurücksetzen, nicht an jeder Ausstiegsstelle.
  // Vergisst man es, bleibt die Shell danach ohne Echo (Abhilfe für den Nutzer: `reset` blind eintippen).
  process.on('exit', () => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdout.write('\n');
  });

  emitKeypressEvents(process.stdin);              // macht aus rohen Bytes (z. B. ESC [ A) 'keypress'-Ereignisse mit Namen
  process.stdin.setRawMode(true);
  process.stdin.resume();

  process.stdin.on('keypress', (_text: string | undefined, key: Key) => {
    // Im Raw-Mode schickt das Terminal bei Strg+C kein SIGINT mehr, sondern das Zeichen. Selbst behandeln,
    // sonst lässt sich das Programm nicht mehr abbrechen.
    if (key.ctrl && key.name === 'c') process.exit(0);
    app.handleKey(key.name);
    draw();
  });
  draw();
}

// ---------------------------------------------------------------- Demo (ohne Terminal)
import assert from 'node:assert/strict';

function runDemo() {
  let quitCalled = false;
  const app = createApp(() => { quitCalled = true; });
  const press = (...keys: string[]) => keys.forEach(k => app.handleKey(k));

  assert.match(app.screens.active.render(), /▸ Zähler/);
  press('up');                                              // Umlauf nach oben: von 0 auf den letzten Eintrag
  assert.match(app.screens.active.render(), /▸ Beenden/);
  press('s', 'return');                                     // "s" ist wie Pfeil runter: wieder Eintrag 0, öffnen
  assert.equal(app.screens.depth, 2);
  press('up', 'up', 'w', 'down');
  assert.equal(app.counter(), 2);

  press('h');                                               // Hilfe mitten aus dem Zähler heraus
  assert.equal(app.screens.depth, 3);
  assert.match(app.screens.active.render(), /confirm\s+return \/ e/);   // Anzeige stammt aus KEYMAP
  press('h');                                               // schon offen: kein zweites Mal stapeln
  assert.equal(app.screens.depth, 3);
  press('escape');                                          // Zurück landet im Zähler, nicht im Hauptmenü
  assert.match(app.screens.active.render(), /Zähler: 2/);
  press('escape', 'escape', 'escape');                      // der unterste Screen bleibt liegen
  assert.equal(app.screens.depth, 1);

  app.handleKey(undefined);                                 // Taste ohne Namen wird ignoriert
  press('x');                                               // unbelegte Taste ebenso
  assert.equal(quitCalled, false);
  press('q');
  assert.equal(quitCalled, true);

  console.log(app.screens.active.render());
  console.log('\ndemo ok: Stack, Tastenbelegung und Menü geprüft');
}

if (process.stdin.isTTY) runInteractive(); else runDemo();
