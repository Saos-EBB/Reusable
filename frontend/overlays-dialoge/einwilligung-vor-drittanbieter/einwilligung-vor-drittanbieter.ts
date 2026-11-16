/*
 * Einwilligung direkt am Feature, bevor etwas von Dritten geladen wird
 *
 * Wozu:      Ein eingebettetes Video, eine Karte oder ein Skript von einem fremden Server überträgt
 *            schon beim Laden die IP-Adresse des Besuchers an den Anbieter. Statt eines Cookie-Banners
 *            für die ganze Seite fragt hier jedes Feature selbst, an seiner Stelle, beim ersten Benutzen.
 *            Wer das Feature nie anfasst, wird nie gefragt und lädt nie etwas Fremdes.
 * Ablauf:    1. Pro Feature eine ID und ein Schlüssel in localStorage ("1" = zugestimmt).
 *            2. Vor der Zustimmung steht nur ein eigener Knopf im DOM. Kein iframe, kein <script>.
 *            3. Klick: schon zugestimmt -> laden. Sonst Hinweis an Ort und Stelle (was lädt, von wem,
 *               Link zur Datenschutzerklärung) mit „Laden“ und „Abbrechen“.
 *            4. „Laden“ speichert die Zustimmung und erzeugt erst dann das fremde Element.
 *            5. Widerruf: Liste aller Features mit Stand und Knopf, gedacht für die Datenschutzseite.
 * Herkunft:  kev.dev: src/consent.ts, src/music/youtube.ts (Hinweis am Knopf),
 *            src/legal/legal-overlay.ts (Widerruf)
 * Braucht:   nichts. Geprüft mit TypeScript 6.
 * Starten:   npx tsc --target es2022 --module es2022 einwilligung-vor-drittanbieter.ts
 *            Eine Seite daneben legen, die nur das Skript lädt (`?demo` schaltet die Demo am Dateiende ein):
 *              <!doctype html><meta charset="utf-8"><body>
 *              <script type="module" src="einwilligung-vor-drittanbieter.js?demo"></script>
 *            dann `python3 -m http.server` und die Seite öffnen.
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800; example.com im Test abgefangen): vor der Zustimmung kein iframe und
 *            keine Anfrage nach außen; „Abbrechen“ lädt nichts; „Laden“ erzeugt das iframe und merkt die
 *            Zustimmung; nach Neuladen lädt der Klick ohne Rückfrage; Widerruf lädt die Seite neu und
 *            es wird wieder gefragt; bei gesperrtem Storage erscheint der Hinweis jedes Mal;
 *            keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Jeder Storage-Zugriff kann werfen (privater Modus, gesperrte Cookies). Ohne try/catch bricht das
 *    ganze Skript ab. Mit: es wird sich nichts gemerkt, der Hinweis kommt einfach wieder.
 *  - Ein iframe mit `hidden` oder `loading="lazy"` zählt nicht: nur was NICHT im DOM ist, lädt sicher nicht.
 *  - Ein Widerruf entfernt bereits geladenen fremden Code nicht. Ist das Feature auf dieser Seite schon
 *    geladen, hilft nur ein Reload.
 *  - Auch die Zustimmung selbst gehört in die Datenschutzerklärung (was gespeichert wird und wie man widerruft).
 */

/** Alle Features, die etwas von Dritten laden. Ein neues Feature = ein Eintrag hier und in KEYS. */
export type ConsentId = 'video' | 'map';

const KEYS: Record<ConsentId, string> = {
  video: 'consent-video',
  map: 'consent-map',
};

export function hasConsent(id: ConsentId): boolean {
  try {
    return localStorage.getItem(KEYS[id]) === '1';
  } catch {
    return false; // im Zweifel: keine Zustimmung
  }
}

export function grantConsent(id: ConsentId): void {
  try {
    localStorage.setItem(KEYS[id], '1');
  } catch {
    // Storage gesperrt: der Hinweis erscheint beim nächsten Mal wieder
  }
}

export function revokeConsent(id: ConsentId): void {
  try {
    localStorage.removeItem(KEYS[id]);
  } catch {
    // Storage gesperrt: dann war auch nichts gespeichert
  }
}

interface GateOptions {
  id: ConsentId;
  /** Der eigene Knopf, der das Feature startet. */
  button: HTMLButtonElement;
  /** Was lädt und von wem, in einem Satz. */
  notice: string;
  privacyHref: string;
  /** Erzeugt das fremde Element. Läuft frühestens nach der Zustimmung. */
  load: () => void;
}

/** Hängt die Rückfrage vor ein Feature. Der Hinweis entsteht erst, wenn er gebraucht wird. */
export function gateBehindConsent({ id, button, notice, privacyHref, load }: GateOptions): void {
  let box: HTMLElement | null = null;

  const closeNotice = (): void => {
    box?.remove();
    box = null;
    button.setAttribute('aria-expanded', 'false');
  };

  const openNotice = (): void => {
    box = document.createElement('div');
    box.className = 'consent-notice';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Einwilligung');

    const text = document.createElement('p');
    const link = document.createElement('a');
    link.href = privacyHref;
    link.textContent = 'Datenschutz';
    text.append(notice + ' ', link);

    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'consent-accept';
    accept.textContent = 'Laden';
    accept.addEventListener('click', () => {
      closeNotice();
      grantConsent(id);
      load();
    });

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'consent-cancel';
    cancel.textContent = 'Abbrechen';
    cancel.addEventListener('click', () => {
      closeNotice();
      button.focus();
    });

    box.append(text, accept, cancel);
    button.after(box); // direkt am Feature, nicht als Banner am Seitenrand
    button.setAttribute('aria-expanded', 'true');
    accept.focus();
  };

  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => {
    if (hasConsent(id)) load();
    else if (box) closeNotice();
    else openNotice();
  });
}

interface RevokeRow {
  id: ConsentId;
  label: string;
  /** Ist das Feature auf dieser Seite schon geladen? Dann stoppt es nur ein Reload. */
  isLoaded: () => boolean;
}

/** Widerruf für die Datenschutzseite: pro Feature der Stand und ein Knopf. */
export function renderRevokeList(slot: HTMLElement, rows: RevokeRow[]): void {
  slot.replaceChildren(
    ...rows.map((row) => {
      const granted = hasConsent(row.id);
      const line = document.createElement('p');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.revoke = row.id;
      button.textContent = 'Widerrufen';
      button.disabled = !granted;
      button.addEventListener('click', () => {
        revokeConsent(row.id);
        if (row.isLoaded()) location.reload();
        else renderRevokeList(slot, rows);
      });
      line.append(`${row.label}: ${granted ? 'erlaubt' : 'nicht erlaubt'} `, button);
      return line;
    }),
  );
}

// ---------- Demo (nur mit ?demo an der Skript-URL) ----------

if (new URL(import.meta.url).searchParams.has('demo')) {
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<h1>Video</h1>
     <div id="player"><button id="play" type="button">▶ Video abspielen</button></div>
     <h2 id="privacy">Datenschutz: Einwilligungen</h2>
     <div id="revoke"></div>`,
  );
  const player = document.getElementById('player')!;
  const revoke = document.getElementById('revoke')!;
  const rows: RevokeRow[] = [{ id: 'video', label: 'Video', isLoaded: () => player.querySelector('iframe') !== null }];

  gateBehindConsent({
    id: 'video',
    button: document.querySelector<HTMLButtonElement>('#play')!,
    notice: 'Das Video kommt von example.com. Beim Laden erfährt der Anbieter deine IP-Adresse.',
    privacyHref: '#privacy',
    load: () => {
      // Erst HIER entsteht das fremde Element.
      const frame = document.createElement('iframe');
      frame.src = 'https://example.com/';
      frame.title = 'Video';
      player.replaceChildren(frame);
      renderRevokeList(revoke, rows);
    },
  });
  renderRevokeList(revoke, rows);
}
