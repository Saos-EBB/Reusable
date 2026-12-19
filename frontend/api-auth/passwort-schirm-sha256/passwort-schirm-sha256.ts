/*
 * Passwort-Schirm im Browser: nur der SHA-256-Hash liegt im Code, der Seiten-Code lädt erst danach
 *
 * Wozu:      Eine versteckte Unterseite einer statischen Website (ohne Server) soll nicht jeder sehen,
 *            der die Adresse errät. Ein Eingabefeld vergleicht den Hash der Eingabe mit einem
 *            hinterlegten Hash und lädt den Code der Seite erst danach per import().
 *            ACHTUNG: Das ist Sichtschutz, kein Zugriffsschutz. Der Seiten-Code liegt weiter öffentlich
 *            auf dem Server, und ein kurzes Passwort lässt sich aus dem Hash durch Ausprobieren finden.
 *            Für alles, was wirklich geheim sein muss, prüft ein Server.
 * Ablauf:    1. Nur wenn der URL-Hash mit #dev beginnt, passiert überhaupt etwas.
 *            2. Schon freigeschaltet (localStorage)? Dann weiter. Sonst Formular einblenden.
 *            3. Eingabe normalisieren, mit crypto.subtle hashen, mit dem Soll-Hash vergleichen;
 *               bei jedem Tastendruck, damit es ohne Enter aufgeht.
 *            4. Treffer: merken, Formular entfernen, Variante zum URL-Hash dynamisch importieren.
 *            5. Ändert sich der URL-Hash, wird die Seite neu geladen (frischer Zustand, Schirm prüft neu).
 * Herkunft:  eigenes Projekt (privat): src/dev-gate.ts, src/saos-entry.ts
 * Braucht:   nichts (Web Crypto; nur auf https oder localhost vorhanden).
 * Starten:   npx tsc --target es2022 --module es2022 passwort-schirm-sha256.ts
 *            In einer leeren Seite einbinden: <script type="module" src="passwort-schirm-sha256.js"></script>
 *            und .../seite.html#dev#secret öffnen. Demo-Passwort: beispiel
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): falsches Passwort
 *            bleibt zu, das richtige öffnet ohne Enter (auch mit Großbuchstaben und Leerzeichen), nach
 *            Neuladen bleibt es offen. Am 2026-11-22 nur der Hash gegen den des Platzhalters getauscht.
 */

// PLATZHALTER: SHA-256 von "beispiel". Im Projekt ersetzen:  printf '<passwort>' | sha256sum
// (normalisierte Form, siehe normalize). Das ist ein Sichtschirm, KEIN Zugriffsschutz: Der Hash ist
// ungesalzen und öffentlich, ein kurzes Passwort findet man durch Ausprobieren in Sekunden, und der
// Seiten-Code liegt ohnehin frei auf dem Server. Nie ein Passwort nehmen, das woanders gilt.
const PASSWORD_HASH = '64c2963a90dc59d44120df2225352276d6ba90db99bbbfe0403cc98709013da6'
const STORAGE_KEY = 'dev-unlocked'

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Nur Buchstaben und Ziffern zählen, Groß/Klein ist egal. Sonst scheitert die Eingabe an
// Autokorrektur (großer Anfangsbuchstabe am Handy), Leerzeichen vom Autofill oder dem Tastatur-Layout.
// Der hinterlegte Hash muss von der schon normalisierten Form stammen.
const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

function isUnlocked(): boolean {
  // Gespeichert wird der Hash, nicht "true": Ändert man das Passwort, sind alte Freischaltungen ungültig.
  // try/catch, weil localStorage im privaten Modus oder bei gesperrten Cookies werfen kann.
  try {
    return localStorage.getItem(STORAGE_KEY) === PASSWORD_HASH
  } catch {
    return false
  }
}

/** Löst auf, sobald das Passwort stimmt (oder schon früher gestimmt hat). */
export function passwordGate(): Promise<void> {
  if (isUnlocked()) return Promise.resolve()

  return new Promise((resolve) => {
    const form = document.createElement('form')
    form.className = 'gate'
    form.innerHTML = `
      <style>
        .gate { position: fixed; inset: 0; display: grid; place-items: center; padding: 16px;
                background: #0b0b0d; color: #e8e2d6; font: 16px/1.4 system-ui, sans-serif; }
        .gate div { display: grid; gap: 12px; width: min(320px, 100%); }
        .gate input, .gate button { font: inherit; padding: 12px 14px; border-radius: 8px; }
        .gate p { margin: 0; min-height: 1.4em; color: #ff8a80; }
      </style>
      <div>
        <input type="password" name="pw" placeholder="Passwort" autocomplete="off" autofocus aria-label="Passwort">
        <button type="submit">Öffnen</button>
        <p role="alert"></p>
      </div>`
    document.body.append(form)
    const input = form.querySelector('input')!
    const message = form.querySelector('p')!

    // crypto.subtle fehlt auf http (z. B. Entwicklungsserver übers WLAN am Handy). Dann lieber sagen,
    // warum nichts geht, statt still zu hängen. Nicht einfach durchlassen: das wäre ein offenes Tor.
    if (!globalThis.crypto?.subtle) {
      message.textContent = 'Geht nur über https oder localhost.'
      input.disabled = true
      return
    }

    let opened = false
    async function check(final: boolean): Promise<void> {
      const typed = input.value
      const matches = (await sha256Hex(normalize(typed))) === PASSWORD_HASH
      // Das Hashen ist asynchron: Beim schnellen Tippen können Prüfungen überlappen. `opened` verhindert
      // doppeltes Auflösen, der Vergleich mit input.value verwirft Ergebnisse zu veraltetem Text.
      if (opened || typed !== input.value) return
      if (!matches) {
        // Nur nach Enter meckern. Beim Tippen wäre „Falsch.“ nach jedem Buchstaben sinnlos.
        if (final) {
          message.textContent = 'Falsch.'
          input.select()
        }
        return
      }
      opened = true
      try {
        localStorage.setItem(STORAGE_KEY, PASSWORD_HASH)
      } catch {
        // privater Modus: dann fragt die Seite beim nächsten Mal eben wieder
      }
      form.remove()
      resolve()
    }

    input.addEventListener('input', () => {
      message.textContent = ''
      void check(false)
    })
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      void check(true)
    })
  })
}

// ---------------------------------------------------------------------------------------------
// Einstieg der versteckten Seite: Der URL-Hash wählt die Variante, geladen wird sie erst nach dem Schirm.
// ---------------------------------------------------------------------------------------------

// Platzhalter für eine eigene Moduldatei, damit das Beispiel aus einer Datei besteht.
// Im Projekt steht in der Tabelle unten einfach:  secret: () => import('./secret/secret')
function inlineModule(source: string): () => Promise<unknown> {
  return () => import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
}

// Dynamischer Import statt statischem: Der Bundler legt jede Variante in eine eigene Datei, die erst
// nach dem Passwort geholt wird. Außerdem bringt jede Variante ihr eigenes CSS mit; statisch importiert
// würde z. B. eine Scroll-Sperre der einen Seite alle anderen treffen.
const VARIANTS: Record<string, () => Promise<unknown>> = {
  secret: inlineModule(`document.body.insertAdjacentHTML('beforeend', '<h1 id="secret">Geheime Seite</h1>')`),
  other: inlineModule(`document.body.insertAdjacentHTML('beforeend', '<h1 id="other">Andere Seite</h1>')`),
}

const hash = location.hash // einmal beim Laden lesen: Die Variante steht damit fest
// Ein neuer Hash lädt die Seite neu. Sonst müsste jede Variante sich selbst wieder abbauen können.
window.addEventListener('hashchange', () => location.reload())

if (hash.startsWith('#dev')) {
  void passwordGate().then(() => {
    const name = hash.slice('#dev#'.length)
    void VARIANTS[name]?.()
  })
}
// Ohne #dev bleibt die Seite leer: Wer die Adresse nur errät, sieht nichts, auch kein Passwortfeld.
