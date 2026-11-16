/*
 * Minimaler Browser-Ersatz für Node-Tests: „alles geht"-Proxy als `document`, Map als localStorage
 *
 * Wozu:      Manche Module fassen schon beim Laden den Browser an (document.createElement('canvas'),
 *            localStorage.getItem, matchMedia). In Node schlägt dann bereits der Import fehl. Statt
 *            jsdom reicht oft ein Proxy, der jeden Zugriff schluckt, plus ein echter Map-Speicher.
 * Ablauf:    1. Proxy bauen, der bei Lesen, Aufrufen und `new` immer wieder sich selbst liefert.
 *            2. localStorage als Map nachbauen (der soll sich wirklich etwas merken, weil Tests
 *               gespeicherte Werte prüfen).
 *            3. Globals setzen, bevor das zu testende Modul geladen wird.
 *            4. Modul laden und nur seine Logik prüfen, nicht das Gezeichnete.
 * Herkunft:  AoeGrinder: tests/setup/browserStub.ts
 * Braucht:   nichts (geprüft mit Node 22). Im Original läuft das unter vitest; die Datei liegt dort
 *            als tests/setup/browserStub.ts und ist der ERSTE Import jeder Testdatei.
 * Starten:   node browser-ersatz-proxy-fuer-node-tests.ts
 * Geprüft:   ja, am 2026-11-16 mit node browser-ersatz-proxy-fuer-node-tests.ts
 */
import assert from 'node:assert/strict';

// ---------------------------------------------------------------- der Ersatz

const g = globalThis as any;

// Ziel ist eine Funktion, damit der Proxy auch aufrufbar und mit `new` nutzbar ist
// (die Fallen `apply` und `construct` greifen nur bei Funktionen als Ziel).
const anything: any = new Proxy(function () {}, {
  get: (_target, key) => {
    // Rechnen und Vergleichen (`el.width * 2`, `${el}`) fragt Symbol.toPrimitive ab.
    // Ohne diese Zeile käme der Proxy zurück, und JS wirft "Cannot convert object to primitive value".
    if (key === Symbol.toPrimitive) return () => 0;
    // `await x` und Promise.resolve(x) prüfen, ob x.then eine Funktion ist. Der Proxy wäre eine,
    // also würde er als Promise behandelt, das nie fertig wird: der Test hängt ohne Fehlermeldung.
    if (key === 'then') return undefined;
    return anything;
  },
  apply: () => anything,
  construct: () => anything,
  set: () => true, // Zuweisungen (`canvas.width = 800`) stillschweigend annehmen
});

const store = new Map<string, string>();
export const fakeStorage = {
  getItem: (key: string) => store.get(key) ?? null, // echtes Verhalten: null, nicht undefined
  setItem: (key: string, value: string) => { store.set(key, String(value)); }, // Browser speichert immer Strings
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear(),
};

// `??=` lässt stehen, was die Umgebung schon mitbringt (z. B. wenn doch einmal jsdom läuft).
// localStorage wird immer ersetzt: Tests sollen nie echten Speicher treffen. Node 22 hat mit
// --experimental-webstorage sogar ein eigenes globales localStorage.
g.localStorage = fakeStorage;
g.location ??= { search: '', hash: '', href: 'http://localhost/' };
g.document ??= anything;
g.window ??= g;
g.addEventListener ??= () => {};
g.dispatchEvent ??= () => true;
g.matchMedia ??= () => anything;
g.requestAnimationFrame ??= () => 0; // Callback wird NICHT aufgerufen: keine Endlosschleife im Test

// ------------------------------------------------- Beispiel: Modul unter Test

// Steht für ein Spielmodul, das beim Laden DOM und Speicher anfasst. In echt ist das eine eigene
// Datei; deshalb muss der Ersatz der erste Import der Testdatei sein. ES-Importe werden in der
// Reihenfolge ihrer Zeilen ausgewertet, und zwar alle vor dem restlichen Code der Datei. Ein
// `globalThis.document = …` im Testcode selbst käme also zu spät.
function loadGameModule() {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let coins = Number(localStorage.getItem('coins') ?? 0);
  return {
    reducedMotion,
    addCoins(n: number) {
      coins += n;
      localStorage.setItem('coins', String(coins));
      return coins;
    },
  };
}

// ----------------------------------------------------------------------- Demo

fakeStorage.setItem('coins', '5');
const game = loadGameModule(); // würde ohne Ersatz mit "document is not defined" scheitern

assert.equal(game.addCoins(3), 8);
assert.equal(fakeStorage.getItem('coins'), '8'); // Speicher merkt sich wirklich etwas
assert.equal(fakeStorage.getItem('unknown'), null);

// Beliebig tiefe Ketten, Aufrufe und `new` liefern wieder den Proxy.
assert.equal(anything.a.b().c, anything);
assert.equal(new anything.Image(), anything);
assert.equal(anything.width * 2, 0); // toPrimitive liefert 0
assert.equal(await anything, anything); // hängt nicht, weil `then` undefined ist

// Grenzen des Tricks:
// - Der Proxy ist "truthy" und als Zahl 0. Logik, die von echten DOM-Werten abhängt
//   (`if (el.offsetWidth > 100)`, `reducedMotion === true`), läuft still in den falschen Zweig.
assert.equal(game.reducedMotion, anything);
// - Bibliotheken, die Rückgabewerte prüfen (WebGL-Renderer: Shader kompiliert? Erweiterung da?),
//   laden damit nicht. Dafür braucht es einen echten Browser (Playwright) oder die Logik muss
//   vom Zeichnen getrennt werden.
// - Der Proxy fängt Tippfehler nicht: `document.creatElement()` „funktioniert" auch.

fakeStorage.clear(); // zwischen Tests leeren, sonst sickern Werte von einem Test in den nächsten
assert.equal(fakeStorage.getItem('coins'), null);
console.log('ok');
