#!/usr/bin/env node
/*
 * .env-Datei sicher anlegen und einzelne Werte patchen: 0600, frische Secrets, kein Zeilenumbruch im Wert
 * Wozu:      Ein CLI legt pro Kunde/Instanz eine .env an (Ports, Passwörter, Session-Secrets) und ändert später einzelne
 *            Werte (z. B. das Admin-Passwort). Typische Fehler dabei: die Datei ist für alle lesbar (0644), ein
 *            Wert aus einer Konfig enthält "\n" und schleust so eine zweite Variable ein, ein `--port 80; rm` landet
 *            ungeprüft in Compose, eine vorhandene .env wird überschrieben und alle Secrets sind weg.
 * Ablauf:    1. Slug und Port per Allowlist-Regex prüfen, bevor irgendetwas geschrieben oder kopiert wird.
 *            2. writeEnv(): bricht ab, wenn die Datei existiert; lehnt Zeilen mit \r/\n im Wert ab; schreibt mit 0600.
 *               Secrets kommen frisch aus randomBytes, nie aus einer Vorlage.
 *            3. setEnv(): Zeile mit KEY= ersetzen oder anhängen, Dateirechte vorher merken und danach wieder
 *               setzen (writeFileSync mit mode wirkt nur beim Anlegen).
 *            4. lockfileHasWorkspace(): legt das CLI einen neuen npm-Workspace an, muss er auch im Root-Lockfile
 *               stehen, sonst scheitert `npm ci` im Docker-Build und in der CI. Prüfen und laut warnen.
 * Herkunft:  myWebLib: bin/mylib.mjs (SLUG, setEnv, writeEnv, port, new)
 * Braucht:   Node 18+, nichts weiter.
 * Starten:   node env-datei-sicher-anlegen-und-patchen.mjs        (Demo in einem Temp-Ordner)
 * Geprüft:   ja, am 2026-12-02 mit `node env-datei-sicher-anlegen-und-patchen.mjs` (Node 22.23).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const KEY = /^[A-Z_][A-Z0-9_]*$/;
export const secret = (bytes = 32) => randomBytes(bytes).toString("hex");

/** Port landet in der .env und in Compose: nur Ziffern. maxPort kleiner, wenn z. B. HTTPS_PORT = Port + 1000. */
export function checkPort(p, maxPort = 65535) {
  if (!/^\d{2,5}$/.test(p ?? "") || Number(p) < 1 || Number(p) > maxPort) {
    throw new Error(`Port: Zahl von 1 bis ${maxPort}`);
  }
  return p;
}

function checkLine(key, value) {
  if (!KEY.test(key)) throw new Error(`.env: ungültiger Name ${JSON.stringify(key)}`);
  // ein Zeilenumbruch im Wert (z. B. ein Name aus einer Konfig) würde weitere Variablen einschleusen
  if (/[\r\n]/.test(String(value))) throw new Error(`.env: Zeilenumbruch im Wert von ${key} nicht erlaubt`);
}

/** Neue .env anlegen. Gibt es sie schon, Abbruch: lieber Fehler als verlorene Secrets. */
export function writeEnv(file, entries) {
  if (existsSync(file)) throw new Error(`${file} gibt es schon`);
  for (const [k, v] of entries) checkLine(k, v);
  // flag "wx": scheitert auch, wenn die Datei zwischen Prüfung und Schreiben entstanden ist
  writeFileSync(file, entries.map(([k, v]) => `${k}=${v}`).concat("").join("\n"), { mode: 0o600, flag: "wx" });
}

/** Einen Wert setzen (Zeile ersetzen oder anhängen). Die Dateirechte bleiben, wie sie waren. */
export function setEnv(file, key, value) {
  checkLine(key, value);
  const mode = statSync(file).mode & 0o777;
  const lines = readFileSync(file, "utf8").split("\n");
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else {
    if (lines.at(-1) === "") lines.pop();
    lines.push(`${key}=${value}`, "");
  }
  writeFileSync(file, lines.join("\n"), { mode });
  chmodSync(file, mode); // mode im writeFileSync gilt nur beim Anlegen
}

/** Steht der Workspace (Pfad relativ zum Repo-Root) im package-lock.json? */
export function lockfileHasWorkspace(lockFile, wsPath) {
  const lock = JSON.parse(readFileSync(lockFile, "utf8"));
  return Boolean(lock.packages?.[wsPath]);
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = mkdtempSync(join(tmpdir(), "env-"));
  const file = join(dir, ".env");

  assert.ok(SLUG.test("acme-shop") && !SLUG.test("../x") && !SLUG.test("Acme") && !SLUG.test("a"));
  assert.equal(checkPort("8080"), "8080");
  for (const bad of ["80; rm -rf /", "0", "70000", "", undefined]) assert.throws(() => checkPort(bad), /Port/);
  assert.throws(() => checkPort("65000", 64535), /64535/);

  const pw = secret(12);
  writeEnv(file, [["PORT", "8080"], ["SESSION_SECRET", secret()], ["ADMIN_PASSWORD", pw], ["SITE_NAME", "Muster GmbH"]]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.notEqual(secret(), secret(), "frisch pro Aufruf");
  assert.throws(() => writeEnv(file, [["PORT", "1"]]), /gibt es schon/);
  assert.throws(() => writeEnv(join(dir, "b.env"), [["SITE_NAME", "x\nADMIN_PASSWORD=offen"]]), /Zeilenumbruch/);
  assert.ok(!existsSync(join(dir, "b.env")), "nichts halb geschrieben");

  setEnv(file, "ADMIN_PASSWORD", "neu");
  setEnv(file, "MAIL_FROM", "shop@example.com");
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes("ADMIN_PASSWORD=neu\n") && !text.includes(pw) && text.endsWith("MAIL_FROM=shop@example.com\n"));
  assert.equal(statSync(file).mode & 0o777, 0o600, "Rechte bleiben nach dem Patchen");
  assert.throws(() => setEnv(file, "MAIL_FROM", "a\r\nX=1"), /Zeilenumbruch/);
  assert.throws(() => setEnv(file, "bad key", "1"), /ungültiger Name/);

  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ packages: { "": {}, "clients/acme-shop": {} } }));
  assert.ok(lockfileHasWorkspace(join(dir, "package-lock.json"), "clients/acme-shop"));
  assert.ok(!lockfileHasWorkspace(join(dir, "package-lock.json"), "clients/neu"));

  rmSync(dir, { recursive: true, force: true });
  console.log("ok: 0600 beim Anlegen und nach dem Patchen, kein Überschreiben, kein Zeilenumbruch, Slug/Port geprüft");
}
