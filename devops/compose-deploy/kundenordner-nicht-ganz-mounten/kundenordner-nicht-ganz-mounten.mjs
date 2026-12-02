#!/usr/bin/env node
/*
 * Kundenordner nie ganz mounten, Variante Staging-Kopie: nur freigegebene Dateien in einen eigenen Ordner kopieren
 * Wozu:      Wenn die Liste der Dateien vom Kunden abhängt (Logo- und Favicon-Name stehen in seiner Konfig, dazu ein
 *            seed/-Ordner), werden Einzeldatei-Binds in Compose unhandlich. Stattdessen baut das Deploy-Skript vor
 *            jedem `up` einen Staging-Ordner mit genau diesen Dateien und mountet nur ihn. .env und backups/ liegen
 *            nie darin.
 * Ablauf:    1. Staging-Ordner (<kunde>/.runtime/) löschen und neu anlegen: nichts Altes bleibt liegen.
 *            2. Konfig lesen; die Dateinamen daraus müssen reine Namen ohne Pfad sein (sonst "../.env").
 *            3. Fehlt eine genannte Datei: Abbruch mit klarer Meldung, nicht still weiter.
 *            4. Freigegebene Dateien und Ordner kopieren. Compose mountet <kunde>/.runtime:/tenant:ro.
 *            5. .runtime/ in .gitignore und in den Ausschluss beim Kopieren von Vorlagen.
 * Herkunft:  myWebLib: bin/mylib.mjs (stageTenant), skeletons/s4-community/deploy/compose.yml
 * Braucht:   Node 22, nichts weiter.
 * Starten:   node kundenordner-nicht-ganz-mounten.mjs            (Demo in einem Temp-Ordner)
 *            node kundenordner-nicht-ganz-mounten.mjs <kundenordner>
 * Geprüft:   ja, am 2026-12-02 mit `node kundenordner-nicht-ganz-mounten.mjs` (Node 22.23, Demo im Temp-Ordner).
 *
 * In Compose:
 *   volumes:
 *     - { type: bind, source: "${CLIENT_HOST}/.runtime", target: /tenant, read_only: true }
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PLAIN_NAME = /^[\w.-]+$/;

export function stageTenant(dir) {
  const out = join(dir, ".runtime");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const cfg = JSON.parse(readFileSync(join(dir, "tenant.json"), "utf8"));
  const files = ["tenant.json", cfg.brand?.logo, cfg.brand?.favicon].filter(Boolean);
  for (const f of files) {
    // "../.env" oder "/etc/passwd" als Logo-Name: hier stoppen, nicht kopieren
    if (!PLAIN_NAME.test(f) || f.startsWith(".")) throw new Error(`tenant.json: Dateiname ohne Pfad erwartet: ${f}`);
    if (!existsSync(join(dir, f))) throw new Error(`${f} fehlt (steht in tenant.json)`);
    cpSync(join(dir, f), join(out, f));
  }
  if (existsSync(join(dir, "seed"))) cpSync(join(dir, "seed"), join(out, "seed"), { recursive: true });
  return out;
}

// ---- Demo -----------------------------------------------------------------------------------------------
const arg = process.argv[2];
if (arg) {
  console.log(`gestaged: ${stageTenant(arg)}`);
} else {
  const dir = mkdtempSync(join(tmpdir(), "kunde-"));
  writeFileSync(join(dir, ".env"), "JWT_SECRET=geheim\n");
  mkdirSync(join(dir, "backups"));
  writeFileSync(join(dir, "backups", "db.sql.gpg"), "dump");
  writeFileSync(join(dir, "logo.svg"), "<svg/>");
  writeFileSync(join(dir, "fav.png"), "PNG");
  mkdirSync(join(dir, "seed"));
  writeFileSync(join(dir, "seed", "users.yml"), "- demo\n");
  writeFileSync(join(dir, "tenant.json"), JSON.stringify({ brand: { logo: "logo.svg", favicon: "fav.png" } }));

  const out = stageTenant(dir);
  assert.deepEqual(readdirSync(out).sort(), ["fav.png", "logo.svg", "seed", "tenant.json"]);
  assert.ok(!existsSync(join(out, ".env")) && !existsSync(join(out, "backups")));

  // Alte Reste verschwinden beim nächsten Lauf.
  writeFileSync(join(out, "alt.txt"), "x");
  stageTenant(dir);
  assert.ok(!existsSync(join(out, "alt.txt")));

  // Pfad im Logo-Namen und fehlende Datei brechen ab.
  writeFileSync(join(dir, "tenant.json"), JSON.stringify({ brand: { logo: "../.env" } }));
  assert.throws(() => stageTenant(dir), /ohne Pfad/);
  writeFileSync(join(dir, "tenant.json"), JSON.stringify({ brand: { logo: ".env" } }));
  assert.throws(() => stageTenant(dir), /ohne Pfad/);
  writeFileSync(join(dir, "tenant.json"), JSON.stringify({ brand: { logo: "fehlt.svg" } }));
  assert.throws(() => stageTenant(dir), /fehlt/);

  rmSync(dir, { recursive: true, force: true });
  console.log("ok: nur freigegebene Dateien im Staging-Ordner, .env und backups/ bleiben draußen");
}
