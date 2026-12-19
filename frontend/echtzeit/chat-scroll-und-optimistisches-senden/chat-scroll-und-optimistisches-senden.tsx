/*
Chat-Liste in React: Sentinel-Knopf, Ältere nachladen ohne Sprung, optimistisches Senden

Wozu:      Dieselben drei Muster wie in der Vanilla-Fassung (.ts nebenan), aber mit den Stellen, an denen
           React sie schwierig macht: Scrollen muss NACH dem Rendern passieren, und ob gescrollt wird,
           hängt davon ab, WARUM sich die Liste geändert hat (vorn eingefügt, hinten angehängt, erste Anzeige).
Ablauf:    1. Sentinel am Listenende + IntersectionObserver setzen `atBottom` (State für den Knopf, Ref für Effekte).
           2. Jede Änderung der Liste vermerkt ihren Grund in `pendingScroll` (Ref), bevor `setMessages` läuft.
           3. Ein `useLayoutEffect` auf `messages` liest den Grund und scrollt: ans Ende (sofort oder weich),
              Position ausgleichen (nach dem Voranstellen) oder gar nicht.
           4. Senden hängt die Nachricht mit `clientId` und Status `pending` an; die Bestätigung ersetzt sie.
           5. Eingehende Nachrichten werden über ein ID-Set entdoppelt.
           6. Das Tipp-Signal geht höchstens alle 2 Sekunden raus.
Herkunft:  YourBrand: frontend/app/(app)/chat/[id]/page.tsx (dort mit socket.io-client und Zustand-Store);
           eigenes Projekt (privat): frontend/src/lib/format.ts (beforeId)
Braucht:   react 19 (läuft auch mit 18). Der Transport (REST, socket.io, …) kommt als `api`-Prop herein,
           die Komponente kennt ihn nicht. In Next.js gehört "use client" in die erste Zeile.
Starten:   in eine React-App legen: <ChatList api={api} />, mit einem Objekt, das `ChatApi` erfüllt.
           Mit socket.io: `send` = emit mit Bestätigungs-Callback, `subscribe` = socket.on("new_message", …).
Geprüft:   ja, am 2026-11-15: tsc --noEmit --strict gegen react 19, dann mit Vite gebaut und in Chromium (Playwright)
           unter <StrictMode> mit einer Server-Attrappe gerendert: Start am Ende, Knopf nach Hochscrollen, Ältere
           laden ohne Sprung, pending wird zu gesendet ohne Duplikat, Fehlversuch wiederholbar; keine Konsolenfehler
*/
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";

export interface Message { id: number; author: "me" | "them"; text: string }
export interface Page { items: Message[]; nextCursor: number | null } // items: neueste zuerst

export interface ChatApi {
  fetchPage(before: number | null): Promise<Page>;
  /** Löst mit der gespeicherten Nachricht auf; wirft, wenn das Senden scheitert. */
  send(text: string, clientId: string): Promise<Message>;
  /** Meldet fremde UND eigene neue Nachrichten (Rundruf). Rückgabe: Abmelden. */
  subscribe(onMessage: (m: Message) => void): () => void;
  typing(): void;
}

interface LocalMessage extends Omit<Message, "id"> {
  id: number | null; // null, solange der Server noch nicht bestätigt hat
  clientId?: string;
  status: "sent" | "pending" | "failed";
}

// Warum sich die Liste gerade geändert hat. Davon hängt ab, wie danach gescrollt wird.
type ScrollIntent =
  | { kind: "bottom"; behavior: ScrollBehavior }
  | { kind: "keep"; heightBefore: number; topBefore: number } // vorn eingefügt: Position halten
  | null;

export function ChatList({ api }: { api: ChatApi }) {
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [draft, setDraft] = useState("");

  const listRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // Refs für alles, was Effekte und Callbacks lesen, ohne dass es ein neues Rendern auslösen soll.
  const atBottomRef = useRef(true);
  const pendingScroll = useRef<ScrollIntent>(null);
  const lastTyping = useRef(0);

  // ------------------------------------------------------------ 1. Sentinel
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      atBottomRef.current = entry.isIntersecting;
      setAtBottom(entry.isIntersecting);
    }, { root: listRef.current, threshold: 0 }); // root = die scrollende Liste, nicht das Fenster
    observer.observe(sentinelRef.current!);
    return () => observer.disconnect();
  }, []);

  // ------------------------------------------------------------ 3. Scrollen nach dem Rendern
  // useLayoutEffect statt useEffect: läuft, nachdem React das DOM geändert hat, aber BEVOR der
  // Browser zeichnet. Mit useEffect wäre der Sprung für einen Frame sichtbar.
  useLayoutEffect(() => {
    const list = listRef.current;
    const intent = pendingScroll.current;
    pendingScroll.current = null; // jede Absicht gilt genau einmal
    if (!list || !intent) return;
    if (intent.kind === "bottom") list.scrollTo({ top: list.scrollHeight, behavior: intent.behavior });
    else list.scrollTop = intent.topBefore + (list.scrollHeight - intent.heightBefore);
  }, [messages, olderCursor]);

  // ------------------------------------------------------------ erste Seite + Abo
  useEffect(() => {
    let cancelled = false; // Strict Mode und schnelle Wechsel: eine verspätete Antwort darf nichts mehr setzen
    api.fetchPage(null).then((page) => {
      if (cancelled) return;
      // Erste Anzeige ohne Animation, sonst läuft die Liste beim Öffnen einmal sichtbar durch.
      pendingScroll.current = { kind: "bottom", behavior: "instant" };
      setMessages(page.items.map((m): LocalMessage => ({ ...m, status: "sent" })).reverse());
      setOlderCursor(page.nextCursor);
    }).catch(() => { /* leere Liste stehen lassen; ein echter Bildschirm zeigt hier einen Fehler */ });

    const unsubscribe = api.subscribe((incoming) => {
      // Nur mitscrollen, wenn der Nutzer unten war. Den Wert JETZT lesen, vor dem Rendern.
      const follow = atBottomRef.current;
      setMessages((prev) => {
        // 5. Duplikat: der Rundruf der eigenen Nachricht kommt nach (oder vor) der Bestätigung.
        // Die Prüfung steht im Updater, weil nur dort der wirklich aktuelle Stand vorliegt.
        if (prev.some((m) => m.id === incoming.id)) return prev;
        // Ein Ref im Updater zu setzen ist vertretbar, weil es bei doppeltem Aufruf (Strict Mode)
        // dasselbe Ergebnis gibt. Außerhalb gesetzt bliebe die Absicht bei einem Duplikat hängen.
        if (follow) pendingScroll.current = { kind: "bottom", behavior: "smooth" };
        return [...prev, { ...incoming, status: "sent" }];
      });
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [api]);

  // ------------------------------------------------------------ Ältere laden
  async function loadOlder() {
    if (olderCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await api.fetchPage(olderCursor);
      const list = listRef.current!;
      // Vor dem Rendern messen; der Layout-Effekt gleicht nach dem Rendern aus.
      pendingScroll.current = { kind: "keep", heightBefore: list.scrollHeight, topBefore: list.scrollTop };
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        const fresh = page.items.filter((m) => !known.has(m.id)).reverse();
        return [...fresh.map((m): LocalMessage => ({ ...m, status: "sent" })), ...prev];
      });
      setOlderCursor(page.nextCursor);
    } catch {
      // Knopf bleibt, nächster Versuch per Klick.
    } finally {
      setLoadingOlder(false);
    }
  }

  // ------------------------------------------------------------ 4. optimistisch senden
  const deliver = useCallback(async (text: string, clientId: string) => {
    const patch = (change: Partial<LocalMessage>) =>
      setMessages((prev) => prev.map((m) => (m.clientId === clientId ? { ...m, ...change } : m)));
    patch({ status: "pending" });
    try {
      const saved = await api.send(text, clientId);
      setMessages((prev) => prev
        // Der Rundruf war schneller als die Bestätigung: seine Zeile entfernen, die eigene behalten
        // (sie steht an der Stelle, an der der Nutzer sie gesehen hat).
        .filter((m) => m.id !== saved.id)
        .map((m) => (m.clientId === clientId ? { ...m, id: saved.id, status: "sent" as const } : m)));
    } catch {
      patch({ status: "failed" }); // Text bleibt stehen, Klick wiederholt
    }
  }, [api]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const clientId = globalThis.crypto?.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    pendingScroll.current = { kind: "bottom", behavior: "smooth" }; // eigene Nachricht: immer ans Ende
    setMessages((prev) => [...prev, { id: null, clientId, author: "me", text, status: "pending" }]);
    setDraft("");
    void deliver(text, clientId);
  }

  // ------------------------------------------------------------ 6. Tipp-Signal
  function onDraftChange(value: string) {
    setDraft(value);
    const now = Date.now();
    if (now - lastTyping.current < 2000) return;
    lastTyping.current = now;
    api.typing();
  }

  return (
    <main className="chat">
      <div ref={listRef} className="list" role="log" aria-label="Nachrichten">
        {olderCursor !== null && (
          <button className="older" type="button" onClick={loadOlder} disabled={loadingOlder}>Ältere laden</button>
        )}
        {messages.map((m) => (
          <div
            // Der Schlüssel darf sich beim Bestätigen NICHT ändern (clientId vor id), sonst baut React
            // die Zeile neu auf: Fokus, Auswahl und CSS-Übergänge gingen verloren.
            key={m.clientId ?? m.id}
            className={`msg ${m.author} ${m.status}`}
            data-id={m.id ?? undefined}
            onClick={m.status === "failed" ? () => void deliver(m.text, m.clientId!) : undefined}
          >
            {m.text}
          </div>
        ))}
        <div ref={sentinelRef} className="sentinel" aria-hidden="true" />
      </div>
      {!atBottom && (
        <button
          className="to-bottom" type="button" aria-label="Zur neuesten Nachricht"
          onClick={() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" })}
        >↓</button>
      )}
      <form className="composer" onSubmit={onSubmit} autoComplete="off">
        <input value={draft} onChange={(e) => onDraftChange(e.target.value)} placeholder="Nachricht" aria-label="Nachricht" maxLength={2000} />
        <button type="submit">Senden</button>
      </form>
    </main>
  );
}
