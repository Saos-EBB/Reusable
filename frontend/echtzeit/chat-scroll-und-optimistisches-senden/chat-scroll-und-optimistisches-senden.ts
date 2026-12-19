/*
Chat-Liste: „nach unten“-Knopf per Sentinel, Ältere nachladen ohne Sprung, optimistisches Senden

Wozu:      Die drei Dinge, an denen selbstgebaute Chat-Ansichten scheitern: (1) wissen, ob der Nutzer
           am Ende der Liste ist, ohne bei jedem Scroll-Event zu rechnen; (2) ältere Nachrichten oben
           einfügen, ohne dass der Text unter dem Finger wegspringt; (3) eine gesendete Nachricht sofort
           zeigen und später mit der Antwort des Servers abgleichen.
Ablauf:    1. Ein leeres Element am Listenende (Sentinel) wird per IntersectionObserver beobachtet.
              Sichtbar = Nutzer ist unten; nicht sichtbar = Knopf „nach unten“ zeigen.
           2. Erste Seite laden, anzeigen, ohne Animation ans Ende springen.
           3. Ältere laden: Cursor = ID der ältesten bekannten Nachricht (`?before=`). Vor dem Einfügen
              die Scrollhöhe merken, danach `scrollTop` um den Zuwachs erhöhen.
           4. Senden: Nachricht sofort mit vorläufiger ID und Status `pending` anhängen.
           5. Bestätigung: vorläufige ID durch die echte ersetzen; Fehler: als `failed` markieren, Klick sendet erneut.
           6. Eingehende Nachrichten: Duplikate über die ID verwerfen; nur mitscrollen, wenn der Nutzer unten war.
           7. Tipp-Signal höchstens alle 2 Sekunden senden.
Herkunft:  YourBrand: frontend/app/(app)/chat/[id]/page.tsx; eigenes Projekt (privat): frontend/src/lib/format.ts (beforeId)
Braucht:   nichts (Browser). Der „Server“ ist hier eine kleine Attrappe im Speicher, es gibt keinen Netzwerkverkehr.
           chat-scroll-und-optimistisches-senden.html und .css im selben Ordner.
Starten:   npx tsc --target es2022 --module es2022 chat-scroll-und-optimistisches-senden.ts   (erzeugt die .js)
           dann chat-scroll-und-optimistisches-senden.html im Browser öffnen.
Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless) über die HTML-Datei: Start am Ende,
           Hochscrollen zeigt den Knopf, Ältere laden verschiebt die sichtbare Nachricht um weniger als 1 px, Senden zeigt pending
           und danach die echte ID, Fehlversuch wird markiert und per Klick wiederholt, Duplikate erscheinen nicht;
           keine Konsolenfehler

Gegenüber dem Original geändert:
- Dort wurde nach dem Voranstellen nur das automatische Scrollen ans Ende unterdrückt. Die Scrollposition
  blieb gleich, der Inhalt rutschte also um die Höhe der neuen Nachrichten nach unten. Hier wird sie ausgeglichen.
- Dort wurde bei jeder eingehenden Nachricht ans Ende gescrollt, auch wenn der Nutzer gerade weiter oben las.
- Die vorläufige Nachricht wird hier über eine `clientId` gezielt ersetzt statt über Inhaltsvergleich.
*/

// Kein import/export: tsc erzeugt ein klassisches Skript, das auch von file:// lädt.
(() => {
  interface Message { id: number; author: "me" | "them"; text: string }
  // Vorläufige Nachrichten haben noch keine Server-ID. Die clientId vergibt der Browser; der Server
  // schickt sie in der Bestätigung zurück, damit klar ist, welche Zeile gemeint war.
  interface LocalMessage extends Omit<Message, "id"> { id: number | null; clientId?: string; status: "sent" | "pending" | "failed" }
  interface Page { items: Message[]; nextCursor: number | null } // items: neueste zuerst

  // ------------------------------------------------------------ Server-Attrappe
  // Steht für: GET /messages?before=<id>, POST /messages bzw. socket.emit("send_message") mit Bestätigung.
  const PAGE_SIZE = 20;
  const store: Message[] = Array.from({ length: 90 }, (_, i) => ({
    id: i + 1, author: i % 3 ? "them" : "me", text: `Nachricht ${i + 1}`,
  }));
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const api = {
    async fetchPage(before: number | null): Promise<Page> {
      await sleep(80);
      const older = store.filter((m) => before === null || m.id < before);
      const items = older.slice(-PAGE_SIZE).reverse();
      return { items, nextCursor: older.length > PAGE_SIZE ? beforeId(items) : null };
    },
    async send(text: string, clientId: string): Promise<Message & { clientId: string }> {
      await sleep(250);
      if (text === "fail" && !failedOnce.has(clientId)) { failedOnce.add(clientId); throw new Error("offline"); }
      const message: Message = { id: store.length + 1, author: "me", text };
      store.push(message);
      // Viele Server schicken die neue Nachricht zusätzlich als Rundruf an alle im Raum, also auch
      // an den Absender. Das ist die Quelle der doppelten Zeilen.
      setTimeout(() => onIncoming(message), 20);
      return { ...message, clientId };
    },
    typing() { stats.typingSignals++; },
  };
  const failedOnce = new Set<string>();

  /** Cursor für die nächstältere Seite: ID der ältesten Zeile einer Seite, die neueste zuerst liefert. */
  function beforeId(rows: { id: number }[]): number | null {
    return rows.length ? rows[rows.length - 1].id : null;
  }

  // ------------------------------------------------------------ Zustand und DOM
  const list = document.getElementById("list")!; // das scrollende Element
  const sentinel = document.getElementById("bottom")!; // leeres Element am Ende der Liste
  const toBottom = document.getElementById("to-bottom") as HTMLButtonElement;
  const olderButton = document.getElementById("older") as HTMLButtonElement;
  const form = document.getElementById("form") as HTMLFormElement;
  const input = document.getElementById("input") as HTMLInputElement;

  const messages: LocalMessage[] = [];
  const knownIds = new Set<number>();
  let olderCursor: number | null = null;
  let atBottom = true;
  const stats = { typingSignals: 0 };

  function renderRow(m: LocalMessage): HTMLElement {
    const row = document.createElement("div");
    row.className = `msg ${m.author} ${m.status}`;
    row.textContent = m.text; // textContent, nie innerHTML: Nachrichten sind fremde Eingaben
    if (m.id !== null) row.dataset.id = String(m.id);
    if (m.clientId) row.dataset.clientId = m.clientId;
    return row;
  }

  // ------------------------------------------------------------ 1. Sentinel statt Scroll-Rechnerei
  // Der Observer meldet sich nur beim Wechsel sichtbar/unsichtbar, nicht bei jedem Scroll-Pixel.
  // root = die Liste selbst; ohne root gälte das Browserfenster, und ein Sentinel in einem
  // scrollenden Kasten wäre fälschlich "sichtbar", sobald der Kasten im Fenster liegt.
  new IntersectionObserver(([entry]) => {
    atBottom = entry.isIntersecting;
    toBottom.hidden = atBottom;
  }, { root: list, threshold: 0 }).observe(sentinel);

  function scrollToBottom(behavior: ScrollBehavior): void {
    // Die Liste selbst scrollen, nicht sentinel.scrollIntoView(): das würde auch alle äußeren
    // Scrollbereiche (die ganze Seite) mitbewegen und ließe den Innenabstand am Listenende stehen.
    list.scrollTo({ top: list.scrollHeight, behavior });
  }
  toBottom.addEventListener("click", () => scrollToBottom("smooth"));

  // ------------------------------------------------------------ 2. erste Seite
  async function loadInitial(): Promise<void> {
    const page = await api.fetchPage(null);
    for (const m of page.items.reverse()) append({ ...m, status: "sent" }); // Seite kommt neueste zuerst
    olderCursor = page.nextCursor;
    olderButton.hidden = olderCursor === null;
    // Beim ersten Mal ohne Animation: sonst sieht man die Liste beim Öffnen einmal ganz durchlaufen.
    scrollToBottom("instant");
  }

  function append(m: LocalMessage): void {
    if (m.id !== null) {
      if (knownIds.has(m.id)) return; // Duplikat (Rundruf nach eigener Bestätigung, doppelter Abruf)
      knownIds.add(m.id);
    }
    messages.push(m);
    list.insertBefore(renderRow(m), sentinel);
  }

  // ------------------------------------------------------------ 3. Ältere laden ohne Sprung
  let loadingOlder = false;
  async function loadOlder(): Promise<void> {
    if (olderCursor === null || loadingOlder) return; // Doppelklick würde dieselbe Seite zweimal holen
    loadingOlder = true;
    olderButton.disabled = true;
    try {
      const page = await api.fetchPage(olderCursor);
      const fresh = page.items.filter((m) => !knownIds.has(m.id)).reverse();

      // Vor dem Einfügen messen. Neue Zeilen oberhalb machen den Inhalt höher, scrollTop bleibt
      // aber gleich: der sichtbare Ausschnitt würde um genau diese Höhe nach unten rutschen.
      const heightBefore = list.scrollHeight;
      const topBefore = list.scrollTop;
      const anchor = olderButton.nextSibling;
      for (const m of fresh) {
        knownIds.add(m.id);
        list.insertBefore(renderRow({ ...m, status: "sent" }), anchor);
      }
      messages.unshift(...fresh.map((m): LocalMessage => ({ ...m, status: "sent" })));
      olderCursor = page.nextCursor;
      olderButton.hidden = olderCursor === null; // ändert die Höhe auch, darum erst danach messen
      // Ausgleich in derselben Aufgabe wie das Einfügen: der Browser zeichnet erst danach,
      // der Sprung wird nie sichtbar. (CSS `overflow-anchor` macht das in Chrome und Firefox
      // von selbst, Safari nicht. Darum ist es in der .css abgeschaltet und hier von Hand gelöst.)
      list.scrollTop = topBefore + (list.scrollHeight - heightBefore);
    } catch {
      // Knopf bleibt stehen, der nächste Klick versucht es noch einmal.
    } finally {
      loadingOlder = false;
      olderButton.disabled = false;
    }
  }
  olderButton.addEventListener("click", loadOlder);

  // ------------------------------------------------------------ 4. + 5. optimistisch senden
  function send(text: string): void {
    const content = text.trim();
    if (!content) return;
    // crypto.randomUUID braucht https oder localhost; als Ersatz reicht hier Zeit + Zufall.
    const clientId = globalThis.crypto?.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const local: LocalMessage = { id: null, clientId, author: "me", text: content, status: "pending" };
    messages.push(local);
    const row = renderRow(local);
    list.insertBefore(row, sentinel);
    scrollToBottom("smooth"); // nach eigenem Senden immer ans Ende, egal wo man gerade war
    void deliver(local, row);
  }

  async function deliver(local: LocalMessage, row: HTMLElement): Promise<void> {
    local.status = "pending";
    row.className = `msg me pending`;
    try {
      const saved = await api.send(local.text, local.clientId!);
      // Erst die ID als bekannt eintragen, dann die Zeile umschreiben: kommt der Rundruf des
      // Servers danach (oder ist er schon da gewesen), wird er als Duplikat erkannt.
      knownIds.add(saved.id);
      document.querySelector(`.msg[data-id="${saved.id}"]:not([data-client-id])`)?.remove(); // Rundruf war schneller
      local.id = saved.id;
      local.status = "sent";
      row.dataset.id = String(saved.id);
      row.className = "msg me sent";
      row.removeAttribute("title");
    } catch {
      // Nicht entfernen: der Text wäre weg. Sichtbar markieren und Wiederholen anbieten.
      local.status = "failed";
      row.className = "msg me failed";
      row.title = "Nicht gesendet. Klicken zum Wiederholen.";
      row.addEventListener("click", () => deliver(local, row), { once: true });
    }
  }

  // ------------------------------------------------------------ 6. eingehende Nachrichten
  function onIncoming(m: Message): void {
    const wasAtBottom = atBottom; // vor dem Einfügen merken; danach ist das Sentinel schon verschoben
    append({ ...m, status: "sent" });
    // Nur mitscrollen, wenn der Nutzer ohnehin unten war. Wer oben liest, behält seine Stelle
    // und sieht den Knopf „nach unten“.
    if (wasAtBottom) scrollToBottom("smooth");
  }

  // ------------------------------------------------------------ 7. Tipp-Signal drosseln
  let lastTyping = 0;
  input.addEventListener("input", () => {
    const now = Date.now();
    if (now - lastTyping < 2000) return; // ein Signal pro Tastendruck wäre ein Dauerfeuer an den Server
    lastTyping = now;
    api.typing();
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault(); // kein Seitenwechsel durch das Formular
    send(input.value);
    input.value = "";
    input.focus(); // auf Mobilgeräten bleibt so die Tastatur offen
  });

  void loadInitial().then(() => { document.documentElement.dataset.ready = "1"; });
  // Für die Prüfung von außen und zum Ausprobieren in der Konsole: chatDemo.receive("Hallo")
  Object.assign(window, {
    chatDemo: {
      stats, messages,
      receive: (text: string) => { const m: Message = { id: store.length + 1, author: "them", text }; store.push(m); onIncoming(m); },
    },
  });
})();
