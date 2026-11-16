/*
 * Frontend-Logik ohne Browser testen: `fetch`/`document` stubben, Fake-Socket, Fake-Timer
 *
 * Wozu:      API-Wrapper und WebSocket-Client eines Frontends laufen in der Node-Umgebung von vitest,
 *            ohne jsdom. Geprüft wird das Verhalten an der Grenze: welche Requests in welcher
 *            Reihenfolge mit welchen Headern, welche Fehlerklasse, welche Reconnect-Abstände.
 * Ablauf:    1. `vi.stubGlobal` ersetzt `fetch` und `document` (nur das Feld `cookie`);
 *               der Fetch-Ersatz sammelt jeden Aufruf in `calls`.
 *            2. Der Socket-Client bekommt eine Fabrik übergeben; im Test liefert sie FakeSockets,
 *               die der Test von Hand öffnet und schließt.
 *            3. `vi.useFakeTimers()` hält die Uhr an, `vi.advanceTimersByTime(ms)` spult vor.
 *            4. Im `afterEach` alles zurücksetzen: `vi.unstubAllGlobals()`, `vi.useRealTimers()`.
 * Herkunft:  YourBrand.0.1: frontend/src/api.test.ts, frontend/src/live.test.ts
 * Braucht:   vitest 5.1 (geprüft mit Node 22). Kein jsdom, `environment: 'node'` ist der Standard.
 * Starten:   Datei als `*.test.ts` ins Projekt legen und `npx vitest run`; so wie sie hier heißt:
 *            npx vitest run --dir . --include '**​/vitest-globale-stubs-und-fake-timer.ts'
 *            (im Befehl `**` und `/` ohne Leerzeichen dazwischen schreiben)
 * Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (7 Tests grün)
 *
 * Das geht nur, weil der Code dafür gebaut ist: der Client nimmt die Socket-Fabrik als Parameter,
 * `timeAgo` bekommt die aktuelle Zeit übergeben, Reaktionen auf 401 hängen an einem austauschbaren
 * `handlers`-Objekt. Code, der `new WebSocket()` oder `Date.now()` tief im Inneren aufruft,
 * lässt sich so nicht greifen. Im Projekt stehen Code und Test in getrennten Dateien.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// =================================================== Code unter Test (gekürzt)

export class ApiError extends Error {
  constructor(public code: string, public status: number) {
    super(code);
  }
}

// Seiteneffekte nach außen gelegt, damit Tests sie mit vi.spyOn beobachten können.
export const handlers = {
  unauthorized: () => { /* in der App: Weiterleitung zum Login */ },
};

function csrfToken(): string | null {
  return /(?:^|; )csrftoken=([^;]+)/.exec(document.cookie)?.[1] ?? null;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const headers = new Headers();
  if (method === 'POST') {
    // Fehlt das Cookie noch, holt ein GET es zuerst.
    if (!csrfToken()) await fetch('/api/csrf', { credentials: 'same-origin' });
    headers.set('X-CSRFToken', csrfToken() ?? '');
    headers.set('Content-Type', 'application/json');
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method, headers, credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('network', 0); // fetch wirft nur bei Netzfehlern, nie bei 4xx/5xx
  }
  if (res.status === 401) handlers.unauthorized();
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(data.error ?? 'unknown', res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
};

// Der Ausschnitt von WebSocket, den der Client wirklich nutzt. Dadurch muss der FakeSocket
// nicht die ganze Browser-Klasse nachbauen.
export interface SocketLike {
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((m: { data: string }) => void) | null;
  send(data: string): void;
  close(): void;
}

export const BACKOFF_START_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;

export class LiveClient {
  nextDelay = BACKOFF_START_MS;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private socket: SocketLike | undefined;
  private listeners = new Map<string, ((data: unknown) => void)[]>();

  // Die Fabrik ist die Naht für den Test. In der App: (url) => new WebSocket(url).
  constructor(private url: string, private createSocket: (url: string) => SocketLike) {}

  on(type: string, fn: (data: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  start() {
    const socket = (this.socket = this.createSocket(this.url));
    socket.onopen = () => { this.nextDelay = BACKOFF_START_MS; }; // erst ein guter Connect setzt zurück
    socket.onmessage = (m) => {
      const event = JSON.parse(m.data) as { type: string; data: unknown };
      for (const fn of this.listeners.get(event.type) ?? []) fn(event.data);
    };
    socket.onclose = () => {
      if (this.stopped) return;
      this.timer = setTimeout(() => this.start(), this.nextDelay);
      this.nextDelay = Math.min(this.nextDelay * 2, BACKOFF_MAX_MS);
    };
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.socket?.close();
  }
}

// Zeit als Parameter statt Date.now() im Inneren: der Test braucht dafür nicht einmal Fake-Timer.
export function timeAgo(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}

// ====================================================================== Tests

type Call = { url: string; init: RequestInit };
let calls: Call[];

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    // Ein echtes Response-Objekt (Node hat es eingebaut) statt `{ json: … }`: dann stimmen
    // auch `ok`, `status` und das Verhalten bei leerem Body mit dem Browser überein.
    return new Response(JSON.stringify(body), { status });
  });
}

describe('api', () => {
  beforeEach(() => {
    calls = [];
    // Der Code liest nur document.cookie, also reicht ein Objekt mit diesem einen Feld.
    vi.stubGlobal('document', { cookie: 'csrftoken=tok123' });
  });
  // Ohne das bleibt der Ersatz für alle folgenden Tests DIESER Datei stehen. Alternativ
  // `unstubGlobals: true` in der vitest-Konfiguration. vi.restoreAllMocks() löst die Spione.
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the CSRF header on POST, not on GET', async () => {
    mockFetch(200, { ok: true });
    await api.get('/me');
    await api.post('/logout');
    const [get, post] = calls;
    // Über `new Headers(…)` lesen: init.headers darf Objekt, Array oder Headers sein,
    // und Header-Namen sind nicht case-sensitiv.
    expect(new Headers(get!.init.headers).has('X-CSRFToken')).toBe(false);
    expect(new Headers(post!.init.headers).get('X-CSRFToken')).toBe('tok123');
    expect(post!.init.credentials).toBe('same-origin');
  });

  it('fetches the CSRF cookie first when it is missing', async () => {
    vi.stubGlobal('document', { cookie: '' });
    mockFetch(200, {});
    await api.post('/logout');
    expect(calls.map((c) => c.url)).toEqual(['/api/csrf', '/api/logout']); // Reihenfolge zählt
  });

  it('maps an error body to ApiError and calls the 401 handler', async () => {
    const spy = vi.spyOn(handlers, 'unauthorized');
    mockFetch(401, { error: 'not_authenticated' });
    // Fehler als Wert auffangen statt expect(...).rejects, um mehrere Felder zu prüfen.
    const error = await api.get('/me').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('not_authenticated');
    expect(spy).toHaveBeenCalledOnce();
  });

  it('turns a network failure into code "network"', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
    const error = (await api.get('/feed').catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('network');
  });
});

class FakeSocket implements SocketLike {
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  send(data: string) { this.sent.push(data); }
  close() { this.onclose?.(); } // Server trennt bzw. Client schließt: beides meldet onclose
  open() { this.onopen?.(); }   // nur im Test: Verbindung „steht"
}

describe('LiveClient', () => {
  let sockets: FakeSocket[];
  const factory = () => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };

  beforeEach(() => {
    sockets = [];
    vi.useFakeTimers(); // ersetzt setTimeout/setInterval/Date; nichts läuft mehr von allein
  });
  afterEach(() => vi.useRealTimers());

  it('reconnects after 1 s, 2 s, 4 s … capped at 30 s, reset after a good connect', () => {
    const client = new LiveClient('ws://localhost/ws', factory);
    client.start();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const wait = client.nextDelay;
      waits.push(wait);
      sockets.at(-1)!.close();
      vi.advanceTimersByTime(wait - 1); // eine Millisekunde zu früh: noch kein neuer Socket
      expect(sockets.length).toBe(i + 1);
      vi.advanceTimersByTime(1);
      expect(sockets.length).toBe(i + 2);
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    sockets.at(-1)!.open();
    expect(client.nextDelay).toBe(1000);
  });

  it('does not reconnect after stop()', () => {
    const client = new LiveClient('ws://localhost/ws', factory);
    client.start();
    client.stop();
    vi.advanceTimersByTime(60_000);
    expect(sockets.length).toBe(1);
  });

  it('delivers events only to listeners of their type', () => {
    const client = new LiveClient('ws://localhost/ws', factory);
    const got: unknown[] = [];
    client.on('message.new', (data) => got.push(data));
    client.start();
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'message.new', data: { id: 1 } }) });
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'other', data: {} }) });
    expect(got).toEqual([{ id: 1 }]);
  });
});

describe('timeAgo', () => {
  it('needs no fake clock because "now" is a parameter', () => {
    const now = new Date('2026-01-01T12:00:00Z');
    expect(timeAgo('2026-01-01T11:59:40Z', now)).toBe('just now');
    expect(timeAgo('2026-01-01T11:15:00Z', now)).toBe('45 min');
    expect(timeAgo('2026-01-01T09:00:00Z', now)).toBe('3 h');
  });
});
