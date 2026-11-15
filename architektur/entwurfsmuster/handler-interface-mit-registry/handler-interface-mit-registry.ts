/*
 * Erweiterbare Spiele über Handler-Interface, Registry und JSON-Zustand
 * Wozu:      Mehrere Varianten derselben Sache (hier Mini-Spiele) sollen dazukommen können, ohne dass
 *            der aufrufende Dienst oder das Datenbankschema sich ändert. Jede Variante steckt hinter
 *            demselben Interface; der Zustand liegt als JSON in EINER Tabelle mit Typ-Spalte.
 * Ablauf:    1. Interface GameHandler: createInitialState, applyMove, getWinner, shapeBoardUpdate.
 *            2. Jedes Spiel implementiert es und meldet sich unter seinem gameType in der Registry an.
 *            3. Der Dienst lädt die Zeile {gameType, state}, holt den Handler aus der Registry,
 *               ruft applyMove und speichert den neuen Zustand zurück.
 *            4. Nach außen geht nie der rohe Zustand, sondern shapeBoardUpdate(state): der Handler
 *               entscheidet, was alle sehen dürfen (verdeckte Züge bleiben verdeckt).
 * Herkunft:  YourBrand: backend/src/modules/(intern)/games/game-handler.interface.ts, game.registry.ts,
 *            rps.handler.ts, tictactoe.handler.ts; Begründung: backend/docs/adr/0001-(intern)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6). Im Original: NestJS, PostgreSQL (JSONB), Redis.
 * Starten:   node handler-interface-mit-registry.ts
 * Geprüft:   ja, am 2026-11-15 mit node handler-interface-mit-registry.ts und tsc --noEmit --strict
 */

// Zustand und Zug sind an der Grenze bewusst untypisiert: so sieht ein JSONB-Feld aus der DB aus.
// Die Form des Zustands ist der Vertrag des Handlers, nicht der Datenbank (ADR: neues Spiel = neuer
// Handler + Registry-Eintrag, keine Schema-Migration).
type Json = Record<string, unknown>;
type Role = 'initiator' | 'target';

interface MoveResult {
  newState: Json;
  finished: boolean;
}

interface GameHandler {
  readonly gameType: string;
  createInitialState(): Json;
  /** Reine Funktion: ändert `state` nicht, liefert einen neuen. Wirft InvalidMoveError bei Regelverstoß. */
  applyMove(state: Json, move: Json, role: Role): MoveResult;
  getWinner(state: Json): Role | null; // null = unentschieden oder noch offen
  /** Momentaufnahme, die an ALLE im Raum gehen darf (auch Zuschauer). */
  shapeBoardUpdate(state: Json): Json;
}

class InvalidMoveError extends Error {}

class GameRegistry {
  private readonly handlers = new Map<string, GameHandler>();

  register(handler: GameHandler): void {
    // Das Original überschreibt hier still. Besser sofort werfen: zwei Handler mit demselben
    // gameType sind ein Verdrahtungsfehler, der sonst erst im Spiel auffällt.
    if (this.handlers.has(handler.gameType)) throw new Error(`Doppelter Spieltyp: ${handler.gameType}`);
    this.handlers.set(handler.gameType, handler);
  }

  get(gameType: string): GameHandler {
    const handler = this.handlers.get(gameType);
    if (!handler) throw new Error(`Unbekannter Spieltyp: ${gameType}`);
    return handler;
  }

  allTypes(): string[] {
    return [...this.handlers.keys()];
  }
}

// ---- Spiel 1: Schere-Stein-Papier (beide ziehen verdeckt und gleichzeitig) ----
const BEATS: Record<string, string> = { rock: 'scissors', paper: 'rock', scissors: 'paper' };

class RpsHandler implements GameHandler {
  readonly gameType = 'rps';

  createInitialState(): Json {
    return { initiator: null, target: null };
  }

  applyMove(state: Json, move: Json, role: Role): MoveResult {
    const choice = move.choice;
    // Der Zug kommt vom Client: alles prüfen, nichts annehmen.
    if (typeof choice !== 'string' || !Object.hasOwn(BEATS, choice)) throw new InvalidMoveError('Unbekannte Wahl');
    if (state[role] !== null) throw new InvalidMoveError('Schon gezogen');
    const newState = { ...state, [role]: choice }; // Kopie: der alte Zustand bleibt unberührt
    return { newState, finished: newState.initiator !== null && newState.target !== null };
  }

  getWinner(state: Json): Role | null {
    const i = state.initiator as string | null;
    const t = state.target as string | null;
    if (!i || !t || i === t) return null;
    return BEATS[i] === t ? 'initiator' : 'target';
  }

  shapeBoardUpdate(state: Json): Json {
    // Kniff: solange nur einer gezogen hat, darf dessen Wahl nicht hinausgehen, sonst liest der
    // Zweite sie im Netzwerk-Tab mit. Deshalb sendet der Dienst nie den rohen Zustand.
    const both = state.initiator !== null && state.target !== null;
    return {
      bothSubmitted: both,
      initiator: both ? state.initiator : null,
      target: both ? state.target : null,
    };
  }
}

// ---- Spiel 2: Nim (abwechselnd 1-3 Hölzer nehmen, wer das letzte nimmt, gewinnt) ----
class NimHandler implements GameHandler {
  readonly gameType = 'nim';

  createInitialState(): Json {
    return { left: 7, turn: 'initiator', lastMover: null };
  }

  applyMove(state: Json, move: Json, role: Role): MoveResult {
    const left = state.left as number;
    const take = move.take;
    if (state.turn !== role) throw new InvalidMoveError('Nicht am Zug');
    if (typeof take !== 'number' || !Number.isInteger(take) || take < 1 || take > 3 || take > left) {
      throw new InvalidMoveError('1 bis 3 Hölzer, höchstens so viele wie da sind');
    }
    const newState = { left: left - take, turn: role === 'initiator' ? 'target' : 'initiator', lastMover: role };
    return { newState, finished: newState.left === 0 };
  }

  getWinner(state: Json): Role | null {
    return state.left === 0 ? (state.lastMover as Role) : null;
  }

  shapeBoardUpdate(state: Json): Json {
    return { left: state.left, turn: state.turn }; // nichts Verdecktes, aber trotzdem eine bewusste Auswahl
  }
}

// ---- Der Dienst kennt nur das Interface ----
// Steht für eine Tabellenzeile: game_type text, state jsonb, winner text.
interface GameRow {
  gameType: string;
  state: string; // serialisiertes JSON, wie es in der Spalte liegt
  winner: Role | 'draw' | null;
}

class GameService {
  // Kein `constructor(private readonly registry: ...)`: Parameter-Properties laufen nicht mit Nodes Type-Stripping.
  private readonly registry: GameRegistry;
  constructor(registry: GameRegistry) {
    this.registry = registry;
  }

  start(gameType: string): GameRow {
    const handler = this.registry.get(gameType);
    return { gameType, state: JSON.stringify(handler.createInitialState()), winner: null };
  }

  /** Liefert, was an die Clients gesendet wird. */
  move(row: GameRow, role: Role, move: Json): Json {
    if (row.winner !== null) throw new InvalidMoveError('Spiel ist beendet');
    const handler = this.registry.get(row.gameType);
    const { newState, finished } = handler.applyMove(JSON.parse(row.state) as Json, move, role);
    // Echte DB: Lesen und Schreiben in einer Transaktion mit SELECT ... FOR UPDATE, sonst
    // überschreiben sich zwei gleichzeitige Züge gegenseitig.
    row.state = JSON.stringify(newState);
    if (finished) row.winner = handler.getWinner(newState) ?? 'draw';
    return { ...handler.shapeBoardUpdate(newState), finished, winner: row.winner };
  }
}

// --- Demo ---
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}
function throwsInvalid(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof InvalidMoveError;
  }
}

const registry = new GameRegistry();
// In NestJS geschieht das in onModuleInit des Spiele-Moduls; hier von Hand.
registry.register(new RpsHandler());
registry.register(new NimHandler());
const service = new GameService(registry);
check(registry.allTypes().join() === 'rps,nim', 'beide angemeldet');

const rps = service.start('rps');
const first = service.move(rps, 'initiator', { choice: 'rock' });
check(first.initiator === null && first.bothSubmitted === false, 'erste Wahl bleibt verdeckt');
check(throwsInvalid(() => service.move(rps, 'initiator', { choice: 'paper' })), 'zweimal ziehen verboten');
const second = service.move(rps, 'target', { choice: 'scissors' });
check(second.finished === true && second.winner === 'initiator' && second.initiator === 'rock', 'aufgedeckt');

const nim = service.start('nim');
check(throwsInvalid(() => service.move(nim, 'target', { take: 1 })), 'falscher Spieler');
check(throwsInvalid(() => service.move(nim, 'initiator', { take: 4 })), 'zu viele');
service.move(nim, 'initiator', { take: 3 });
service.move(nim, 'target', { take: 1 });
const last = service.move(nim, 'initiator', { take: 3 });
check(last.left === 0 && last.winner === 'initiator', 'letztes Holz gewinnt');

// applyMove ist rein: derselbe Zustand, derselbe Zug -> dasselbe Ergebnis, Eingabe unverändert.
// Deshalb lassen sich Handler ohne DB, Framework und Mocks testen.
const before = { left: 7, turn: 'initiator', lastMover: null };
new NimHandler().applyMove(before, { take: 2 }, 'initiator');
check(before.left === 7, 'Eingabezustand unverändert');
let unknownThrows = false;
try {
  registry.get('chess');
} catch {
  unknownThrows = true;
}
check(unknownThrows, 'unbekannter Typ wirft');
console.log('rps:', second, '\nnim:', last, '\nok');
