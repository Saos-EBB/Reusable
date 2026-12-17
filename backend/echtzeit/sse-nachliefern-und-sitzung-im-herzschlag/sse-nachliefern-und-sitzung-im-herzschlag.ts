/*
 * SSE mit Zielen pro Nutzer oder Recht, Nachliefern per Last-Event-ID aus Ringpuffer, Herzschlag prüft die Sitzung neu
 *
 * Wozu:      Ein Kanal pro angemeldeter Sitzung, über den der Server gezielt sendet: an einen Nutzer ("du hast
 *            eine neue Nachricht") oder an alle mit einem Recht ("neue Reklamation" an alle mit shop.admin).
 *            Weiterführung von ../sse-kanal-im-node-http-server/ (dort nur Broadcast an alle, ohne Anmeldung
 *            und ohne Nachliefern). Hier dazu: Wer kurz offline war, bekommt die verpassten Events; wer
 *            abgemeldet oder gesperrt wird oder ein Recht verliert, merkt das spätestens beim nächsten Herzschlag.
 * Ablauf:    1. an(ziel, event, daten): fortlaufende id vergeben, Event in den Ringpuffer (letzte 1000) legen,
 *               an jede offene Verbindung schreiben, deren Nutzer zum Ziel passt.
 *            2. verbinde(req, res): authentifiziere(req) aufrufen, ohne Sitzung 401. Sonst Header
 *               (text/event-stream, no-store, X-Accel-Buffering: no) und "retry: 3000" senden.
 *            3. Schickt der Browser beim Neuverbinden Last-Event-ID, zuerst alle passenden Events mit größerer
 *               id aus dem Puffer schreiben, DANACH die Verbindung eintragen. Beides synchron, ohne await
 *               dazwischen: Kein an() kann sich dazwischenschieben, also nichts doppelt und nichts verloren.
 *            4. Herzschlag alle 25 s: authentifiziere(req) erneut aufrufen. null oder ein anderer Nutzer →
 *               Verbindung schließen (EventSource verbindet neu und bekommt dann 401). Sonst die Rechte am
 *               Eintrag ersetzen und ": ping" schreiben (hält Proxys mit Leerlauf-Timeout offen).
 *            5. fuerModul(name, kanal): Ein Modul darf nur Events mit eigenem Präfix senden ("chat.neu"
 *               aus "chat"), damit kein Modul fremde Ereignisse vortäuscht.
 *            6. stoppen(): alle Verbindungen beenden und den Socket schließen, sonst wartet server.close()
 *               auf die offenen Keep-Alive-Verbindungen.
 * Herkunft:  Saos' eigener Code: myWebLib, packages/kernel/src/echtzeit.ts und echtzeit.test.ts. Hier ohne
 *            den Kernel-Host (Router, HttpFehler, Strom) direkt auf node:http umgeschrieben; der Herzschlag
 *            schreibt nicht mehr in bereits beendete Antworten.
 * Braucht:   nur Node 22.18+ bzw. 23.6+ (node:http, fetch, Typen werden beim Start entfernt). Die Dateien
 *            sind ES-Module: Das package.json im Ordner ("type": "module") sorgt dafür, dass Node sie auch
 *            dann so lädt, wenn ein übergeordnetes package.json "type": "commonjs" setzt (sonst
 *            "SyntaxError: Cannot use import statement outside a module"). Beim Übernehmen in ein Projekt
 *            gilt dessen package.json; dort muss "type": "module" stehen oder die Endung .mts sein.
 * Starten:   node --test sse-nachliefern-und-sitzung-im-herzschlag.test.ts
 * Geprüft:   ja, am 2026-12-17 mit node --test sse-nachliefern-und-sitzung-im-herzschlag.test.ts im Snippet-Ordner
 *            (Node 26.15.0; ebenso in einer Kopie unter einem package.json mit "type": "commonjs";
 *            7 Tests grün: Ziel pro Nutzer/Recht, 401 ohne Sitzung, Abbruch während der Anmeldung, Reconnect mit Last-Event-ID liefert genau die
 *            verpassten Events, Ringpuffer, Herzschlag mit 30/40 ms Frist (Rechte neu, null → zu, anderer Nutzer
 *            → zu, Fehler → offen), Präfix pro Modul, Stopp < 1 s); tsc 7.0.2 --strict ohne Fehler. Gegenprobe:
 *            ohne Rechte-Update, ohne Nutzer-Vergleich, ohne destroyed-Prüfung nach der Anmeldung, mit ">=" statt ">" und ohne stoppen() schlagen Tests fehl
 *            bzw. hängen. Kein echter Browser (EventSource), kein Proxy davor.
 *
 * Bewusst nicht enthalten:
 *  - Browser-Client: siehe frontend/echtzeit/. EventSource schickt Last-Event-ID beim Neuverbinden von selbst.
 *  - Mehrere Prozesse: Puffer und Verbindungen liegen im Speicher dieses Prozesses (ein Prozess pro Mandant).
 *    Für mehrere Instanzen siehe ../socketio-redis-adapter-sticky/.
 *  - Lücken-Meldung: Liegt die Last-Event-ID vor dem ältesten Event im Puffer (länger offline, Neustart des
 *    Servers), fehlen Events still. Wer das wissen muss, vergleicht letzte mit der kleinsten id im Puffer
 *    und schickt dem Client ein Event "bitte neu laden".
 */
import type { IncomingMessage, ServerResponse } from "node:http";

export type Ziel = { readonly nutzer: string } | { readonly recht: string };

export interface Nutzer {
  readonly id: string;
  readonly rechte: ReadonlySet<string>;
}

export interface SseOptionen {
  /** Liest Cookie/Token aus dem Request und liefert den Nutzer oder null (abgemeldet, gesperrt, abgelaufen). */
  readonly authentifiziere: (req: IncomingMessage) => Promise<Nutzer | null>;
  readonly herzschlagMs?: number; // Standard 25 000; viele Proxys trennen nach 30 bis 60 s ohne Daten
  readonly puffer?: number;       // Standard 1000 Events
  readonly warn?: (text: string, fehler: unknown) => void;
}

interface Ereignis {
  readonly id: number;
  readonly ziel: Ziel;
  readonly event: string;
  readonly daten: string; // schon als JSON, einmal serialisiert statt pro Empfänger
}

interface Verbindung {
  nutzer: Nutzer; // wird beim Herzschlag ersetzt
  readonly res: ServerResponse;
}

// Punkt Pflicht, nur Kleinbuchstaben: verhindert auch, dass ein Name mit "\n" eigene SSE-Zeilen einschleust.
const EVENTNAME = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/;

const passt = (ziel: Ziel, n: Nutzer): boolean => ("nutzer" in ziel ? ziel.nutzer === n.id : n.rechte.has(ziel.recht));

export class SseKanal {
  readonly #verbindungen = new Set<Verbindung>();
  readonly #puffer: Ereignis[] = [];
  readonly #max: number;
  readonly #herzschlagMs: number;
  #id = 0;
  // Kein "private readonly opt" im Konstruktor: Node entfernt nur Typen und kennt Parameter-Properties nicht.
  readonly opt: SseOptionen;

  constructor(opt: SseOptionen) {
    this.opt = opt;
    this.#max = opt.puffer ?? 1000;
    this.#herzschlagMs = opt.herzschlagMs ?? 25_000;
  }

  get anzahl(): number {
    return this.#verbindungen.size;
  }

  /** Sendet an alle passenden offenen Verbindungen, merkt sich das Event für Reconnects und liefert die id. */
  an(ziel: Ziel, event: string, daten: unknown): number {
    if (!EVENTNAME.test(event)) throw new Error(`Eventname ungültig: ${event}`);
    const e: Ereignis = { id: ++this.#id, ziel, event, daten: JSON.stringify(daten ?? null) };
    this.#puffer.push(e);
    if (this.#puffer.length > this.#max) this.#puffer.shift(); // bei 1000 Einträgen billig genug
    for (const v of this.#verbindungen) if (passt(ziel, v.nutzer)) schreibe(v.res, e);
    return e.id;
  }

  /** Request-Handler für GET /events. Das Promise endet, wenn die Verbindung zu ist. */
  async verbinde(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const nutzer = await this.opt.authentifiziere(req);
    // Client während des await gegangen: 'close' ist schon gefeuert, ein späterer Listener käme nie dran.
    // Ohne diese Prüfung bliebe der Eintrag samt Herzschlag-Timer für immer in #verbindungen.
    if (res.destroyed || res.writableEnded) return;
    if (!nutzer) {
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"fehler":"nicht_angemeldet"}');
      return;
    }
    const roh = req.headers["last-event-id"];
    // Nur Ziffern annehmen: Der Header kommt vom Client und ist beliebig.
    const letzte = typeof roh === "string" && /^\d{1,15}$/.test(roh) ? Number(roh) : undefined;

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no", // nginx puffert sonst die Antwort und Events kommen erst in Blöcken an
    });
    res.write("retry: 3000\n\n"); // Wartezeit des Browsers vor dem Neuverbinden; sendet zugleich die Header

    const v: Verbindung = { nutzer, res };
    // Erst nachliefern, dann eintragen (siehe Ablauf 3). Kein await zwischen diesen beiden Zeilen.
    if (letzte !== undefined) for (const e of this.#puffer) if (e.id > letzte && passt(e.ziel, nutzer)) schreibe(res, e);
    this.#verbindungen.add(v);

    await new Promise<void>((fertig) => {
      const herz = setInterval(() => {
        this.opt.authentifiziere(req).then(
          (n) => {
            if (res.writableEnded) return; // während des await geschlossen
            // Anderer Nutzer: Cookie wurde getauscht. Nicht stillschweigend umhängen, neu verbinden lassen.
            if (!n || n.id !== v.nutzer.id) { res.end(); return; }
            v.nutzer = n; // ab jetzt zählen die neuen Rechte für Ziele { recht }
            res.write(": ping\n\n");
          },
          // Datenbank kurz weg: Verbindung lassen, beim nächsten Herzschlag erneut prüfen.
          (fehler: unknown) => this.opt.warn?.("SSE: Sitzung prüfen fehlgeschlagen", fehler),
        );
      }, this.#herzschlagMs);
      herz.unref(); // hält den Prozess nicht am Leben
      res.on("close", () => {
        clearInterval(herz);
        this.#verbindungen.delete(v);
        fertig();
      });
    });
  }

  /** Beim Herunterfahren vor server.close() aufrufen. */
  stoppen(): void {
    // end() beendet die Antwort, danach ist der Keep-Alive-Socket leer und server.close() schließt ihn (Node 19+).
    // destroy() schließt ihn zusätzlich sofort, auch wenn der Server ihn sonst noch offen hielte.
    for (const v of this.#verbindungen) v.res.end(() => v.res.socket?.destroy());
  }
}

function schreibe(res: ServerResponse, e: Ereignis): void {
  // Bewusst ohne "event:"-Zeile: Der Browser bekommt alles über onmessage und verteilt nach dem Namen im
  // JSON selbst (auch nach Mustern wie *.alarm). JSON.stringify erzeugt keine Zeilenumbrüche, also genügt
  // eine data-Zeile; der Eventname ist durch EVENTNAME schon sicher.
  res.write(`id: ${e.id}\ndata: {"event":"${e.event}","daten":${e.daten}}\n\n`);
}

/** Was ein Modul bekommt: senden nur mit eigenem Präfix. */
export interface ModulKanal {
  an(ziel: Ziel, event: string, daten: unknown): number;
}

export function fuerModul(name: string, kanal: SseKanal): ModulKanal {
  return {
    an(ziel, event, daten) {
      if (!event.startsWith(`${name}.`)) throw new Error(`Modul '${name}' darf '${event}' nicht senden (Präfix '${name}.')`);
      return kanal.an(ziel, event, daten);
    },
  };
}
