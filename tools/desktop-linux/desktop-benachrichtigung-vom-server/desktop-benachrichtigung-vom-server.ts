/*
 * Desktop-Benachrichtigung aus dem Serverprozess (notify-send, best effort)
 *
 * Wozu:      Ein lokaler Server (z. B. ein Werkzeug mit Web-UI) meldet das Ende eines langen
 *            Laufs als Desktop-Benachrichtigung. Anders als die Notification-API des Browsers
 *            kommt die Meldung auch dann an, wenn der Tab im Hintergrund oder geschlossen ist,
 *            denn der Lauf lebt im Serverprozess.
 * Ablauf:    1. Nur unter Linux weitermachen, sonst still zurückkehren.
 *            2. `notify-send` mit `execFile` und Argument-Array starten (keine Shell).
 *            3. Jeden Fehler schlucken: Die Meldung ist Beiwerk, der Lauf darf daran nie scheitern.
 * Herkunft:  eigenes Projekt (privat): lib/desktop-notify.ts
 * Braucht:   Node >= 22.18 (führt .ts direkt aus); zur Laufzeit libnotify (`notify-send`) und
 *            einen laufenden Benachrichtigungsdienst (mako, dunst, GNOME, KDE ...).
 * Starten:   node desktop-benachrichtigung-vom-server.ts
 * Geprüft:   ja, am 2026-11-16 mit `node desktop-benachrichtigung-vom-server.ts` und
 *            `tsc --noEmit --strict`. In der Prüfumgebung gibt es kein notify-send: geprüft sind
 *            die übergebenen Argumente und dass ein fehlendes Programm nichts wirft, nicht die
 *            sichtbare Meldung.
 */
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';

// Der Starter ist austauschbar, damit ein Test die Argumente sehen kann, ohne etwas zu starten.
type Runner = (file: string, args: string[], done: (error: Error | null) => void) => void;

const realRunner: Runner = (file, args, done) => {
  // execFile statt exec: Die Argumente gehen als Array direkt an das Programm. Es gibt keine
  // Shell dazwischen, also kann ein Titel wie `"; rm -rf ~` oder `$(...)` nichts anrichten und
  // man muss nichts quoten.
  // Auch "Programm nicht installiert" (ENOENT) landet hier im Callback und nicht als Exception.
  execFile(file, args, { timeout: 5000 }, (error) => done(error));
};

export function desktopNotify(
  title: string,
  body: string,
  options: { appName?: string; platform?: string; run?: Runner } = {},
): void {
  const { appName = 'my-tool', platform = process.platform, run = realRunner } = options;
  // notify-send gibt es nur auf Linux-Desktops. Woanders passiert schlicht nichts.
  if (platform !== 'linux') return;
  try {
    // `--` beendet die Optionen: Ein Titel, der mit "-" anfängt ("-3 Treffer"), würde sonst als
    // Option gelesen und notify-send bräche ab.
    run('notify-send', [`--app-name=${appName}`, '--', title, body], () => {
      /* Fehler absichtlich ignoriert: nicht installiert, kein Dienst, keine Sitzung (SSH, Docker) */
    });
  } catch {
    /* auch ein kaputter Aufruf darf den Lauf nicht abbrechen */
  }
}

// Fallstrick: Läuft der Server als systemd-Dienst oder per SSH, fehlen DBUS_SESSION_BUS_ADDRESS
// und XDG_RUNTIME_DIR. Dann findet notify-send den Dienst nicht. Für einen User-Dienst
// (`systemctl --user`) sind beide gesetzt.

// --- Demo -----------------------------------------------------------------------------------
const calls: { file: string; args: string[] }[] = [];
const fakeRunner: Runner = (file, args, done) => {
  calls.push({ file, args });
  done(new Error('ENOENT')); // so tun, als fehle das Programm
};

desktopNotify('-3 neue Treffer', 'Lauf "nightly" fertig; $(whoami)', { platform: 'linux', run: fakeRunner });
assert.deepEqual(calls, [
  { file: 'notify-send', args: ['--app-name=my-tool', '--', '-3 neue Treffer', 'Lauf "nightly" fertig; $(whoami)'] },
]);

desktopNotify('x', 'y', { platform: 'darwin', run: fakeRunner });
assert.equal(calls.length, 1, 'außerhalb von Linux wird nichts gestartet');

// Echter Aufruf: darf nie werfen, egal ob notify-send vorhanden ist.
desktopNotify('Lauf fertig', '12 Einträge verarbeitet');
console.log('ok: Argumente stimmen, fehlendes notify-send wird ignoriert');
