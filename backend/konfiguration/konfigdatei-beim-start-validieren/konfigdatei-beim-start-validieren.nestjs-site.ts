/*
 * Konfiguration beim Start validieren und laut scheitern (Variante NestJS: site.json mit eigenem Validator)
 *
 * Wozu:      Name, Logo, Standard-Design, Sprache und Rechtsangaben eines Shops stehen in einer JSON-Datei,
 *            die ein Mensch pflegt. Ein Tippfehler darin soll nicht erst Wochen später auf einer Rechnung
 *            auffallen. Deshalb prüft das Backend die Datei beim Start und startet nicht, wenn etwas fehlt.
 * Ablauf:    1. Schema als verschachtelte Klassen mit class-validator-Decorators.
 *            2. plainToInstance + validateSync mit `whitelist` und `forbidNonWhitelisted`.
 *            3. Fehler rekursiv flach machen: eine Zeile pro Fehler, mit vollem Pfad ("legal.email: ...").
 *            4. Regeln über mehrere Felder von Hand nachziehen (nur wenn das Schema stimmt).
 *            5. ALLE Fehler in einer Meldung werfen; Ergebnis im Modul merken.
 *            6. main: `bootstrap().catch(err => { console.error(err); process.exit(1) })`.
 *            7. Dateien aus dem Konfig-Ordner (Logo, Favicon) nur ausliefern, wenn die Konfig sie nennt.
 * Herkunft:  eigenes Projekt (privat): backend/src/common/site/site-config.ts, site.controller.ts, site-config.spec.ts,
 *            backend/src/main.ts, site/site.json
 * Braucht:   class-validator 0.15, class-transformer 0.5, reflect-metadata.
 *            Decorators: tsc mit experimentalDecorators + emitDecoratorMetadata.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop
 *              --skipLibCheck --outDir out konfigdatei-beim-start-validieren.nestjs-site.ts
 *              && node out/konfigdatei-beim-start-validieren.nestjs-site.js
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl unter "Starten" (class-validator 0.15.1, Node 22)
 */
import 'reflect-metadata' // Nest lädt das im Bootstrap selbst; Worker, Seeds und Tests nicht
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { plainToInstance, Type } from 'class-transformer'
import {
  IsBoolean, IsDefined, IsEmail, IsIn, IsOptional, IsString, Length, Matches, ValidateNested, validateSync,
  type ValidationError,
} from 'class-validator'

export interface SiteConfig {
  brand: { name: string; logo?: string; favicon?: string }
  theme: { default: 'dark' | 'light' }
  legal: { name: string; email: string; vatId?: string; taxNumber?: string; smallBusiness?: boolean }
}

// Reine Dateinamen, nie Pfade: Die Namen werden später an den Konfig-Ordner gehängt.
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}\.(png|jpg|webp|svg|ico)$/

class BrandSchema {
  @IsString() @Length(1, 60) name!: string
  @IsOptional() @Matches(ASSET_NAME) logo?: string
  @IsOptional() @Matches(ASSET_NAME) favicon?: string
}
class ThemeSchema {
  @IsIn(['dark', 'light']) default!: 'dark' | 'light'
}
class LegalSchema {
  @IsString() @Length(1, 120) name!: string
  @IsEmail() email!: string
  @IsOptional() @Matches(/^DE\d{9}$/) vatId?: string
  @IsOptional() @IsString() @Length(5, 30) taxNumber?: string
  @IsOptional() @IsBoolean() smallBusiness?: boolean
}
class SiteSchema {
  // @ValidateNested() allein prüft nichts: Ohne @Type(() => Klasse) bleibt das Kind ein nacktes Objekt
  // ohne Decorator-Metadaten. Mit forbidNonWhitelisted gibt es dann sogar falsche Fehler.
  // @IsDefined() dazu: @ValidateNested() überspringt einen FEHLENDEN Block ohne Fehler. Im Original fehlte
  // das; ohne `legal` kam dann statt einer klaren Meldung ein TypeError aus den Regeln weiter unten.
  @IsDefined() @ValidateNested() @Type(() => BrandSchema) brand!: BrandSchema
  @IsDefined() @ValidateNested() @Type(() => ThemeSchema) theme!: ThemeSchema
  @IsDefined() @ValidateNested() @Type(() => LegalSchema) legal!: LegalSchema
}

/** class-validator liefert einen Baum (children). Daraus eine flache Liste "pfad: meldung". */
function flatten(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => {
    const p = prefix ? `${prefix}.${e.property}` : e.property
    return [...Object.values(e.constraints ?? {}).map((m) => `${p}: ${m}`), ...flatten(e.children ?? [], p)]
  })
}

export function parseSiteConfig(raw: unknown): SiteConfig {
  const schema = plainToInstance(SiteSchema, raw)
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    throw new Error('site.json ist ungültig:\n  - Erwartet wird ein Objekt')
  }
  // whitelist + forbidNonWhitelisted: Ein unbekannter Schlüssel ("emial") ist ein Fehler und wird nicht
  // still verworfen. Ohne das sähe ein vertipptes optionales Feld wie "nicht gesetzt" aus.
  const errors = flatten(validateSync(schema, { whitelist: true, forbidNonWhitelisted: true }))
  if (!errors.length) {
    // Regeln über mehrere Felder erst, wenn die Einzelfelder stimmen (sonst Folgefehler).
    if (!schema.legal.vatId && !schema.legal.taxNumber) errors.push('legal: vatId oder taxNumber fehlt (Pflichtangabe auf Rechnungen)')
    if (schema.legal.smallBusiness && !schema.legal.taxNumber) errors.push('legal.smallBusiness braucht legal.taxNumber')
  }
  // Alle Fehler auf einmal: Wer die Datei repariert, will nicht fünfmal neu starten.
  if (errors.length) throw new Error(`site.json ist ungültig:\n  - ${errors.join('\n  - ')}`)
  // Als schlichtes Objekt zurückgeben, nicht als Klasseninstanz (wird als JSON ausgeliefert).
  return { brand: { ...schema.brand }, theme: { ...schema.theme }, legal: { ...schema.legal } }
}

export function siteDir(): string {
  return process.env.SITE_DIR || path.resolve(process.cwd(), 'site')
}

let cached: SiteConfig | null = null

/** Reine Funktion ohne DI: Web-Prozess, Worker und Seeds rufen dieselbe auf. Einmal pro Prozess gelesen;
 *  eine Änderung der Datei braucht einen Neustart (und wird dabei wieder geprüft). */
export function loadSiteConfig(): SiteConfig {
  if (cached) return cached
  const file = path.join(siteDir(), 'site.json')
  if (!fs.existsSync(file)) throw new Error(`site.json nicht gefunden: ${file} (SITE_DIR=${siteDir()})`)
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`site.json ist kein gültiges JSON: ${(err as Error).message}`)
  }
  return (cached = parseSiteConfig(raw))
}

const ASSET_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
}

/**
 * Für `GET /site/asset/:name`. Liefert nur die zwei Dateien, die die Konfig nennt, nie beliebige aus dem
 * Ordner (dort liegt auch site.json selbst). Im Controller: null → NotFoundException, sonst Header setzen
 * und res.sendFile(file).
 */
export function resolveSiteAsset(name: string): { file: string; headers: Record<string, string> } | null {
  const { logo, favicon } = loadSiteConfig().brand
  if (name !== logo && name !== favicon) return null
  return {
    file: path.resolve(siteDir(), name),
    headers: {
      'Content-Type': ASSET_TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream',
      // Ein SVG kann <script> enthalten. Wird es direkt geöffnet, liefe das auf der eigenen Domain.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Cache-Control': 'public, max-age=300',
    },
  }
}

/*
 * main.ts: Ein Fehler beim Start beendet den Prozess mit Code 1. Ohne das catch bleibt je nach Fehler
 * ein halb gestarteter Prozess stehen, und der Orchestrator hält ihn für gesund.
 *
 *   async function bootstrap() {
 *     loadSiteConfig()                       // wirft bei kaputter Datei, vor app.listen()
 *     const app = await NestFactory.create(AppModule)
 *     await app.listen(process.env.PORT ?? 3000)
 *   }
 *   bootstrap().catch((err) => { console.error(err); process.exit(1) })
 */

// ---------------------------------------------------------------- Demo
function demo() {
  const valid = {
    brand: { name: 'Beispielshop', logo: 'logo.svg', favicon: 'favicon.png' },
    theme: { default: 'dark' },
    legal: { name: 'Vorname Nachname', email: 'hallo@example.com', taxNumber: '12/345/67890', smallBusiness: true },
  }
  // Über JSON vergleichen: Mit target es2022 legt TypeScript deklarierte Klassenfelder als `undefined` an,
  // nicht gesetzte optionale Felder (vatId) sind also als undefined vorhanden. In der JSON-Antwort fehlen sie.
  assert.deepEqual(JSON.parse(JSON.stringify(parseSiteConfig(valid))), valid)

  const messageOf = (raw: unknown) => { try { parseSiteConfig(raw); return '' } catch (e) { return (e as Error).message } }

  // Mehrere Fehler in verschiedenen Ebenen kommen zusammen, jeweils mit Pfad.
  const many = messageOf({
    brand: { name: '', logo: '../secret.png' },
    theme: { default: 'blue' },
    legal: { name: 'X', email: 'keine-mail', emial: 'tippfehler@example.com' },
  })
  for (const part of ['brand.name:', 'brand.logo:', 'theme.default:', 'legal.email:', 'legal.emial: property emial should not exist']) {
    assert.ok(many.includes(part), `${part} fehlt in:\n${many}`)
  }
  assert.match(messageOf({ ...valid, legal: { name: 'X', email: 'a@example.com' } }), /vatId oder taxNumber fehlt/)
  assert.match(messageOf({ ...valid, legal: { name: 'X', email: 'a@example.com', vatId: 'DE123456789', smallBusiness: true } }), /smallBusiness braucht/)
  assert.match(messageOf({ theme: { default: 'dark' } }), /brand: /) // fehlender Block
  assert.match(messageOf('text'), /ungültig/)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-demo-'))
  process.env.SITE_DIR = dir
  try {
    assert.throws(() => loadSiteConfig(), /site\.json nicht gefunden/)
    fs.writeFileSync(path.join(dir, 'site.json'), '{ kaputt')
    assert.throws(() => loadSiteConfig(), /kein gültiges JSON/)
    fs.writeFileSync(path.join(dir, 'site.json'), JSON.stringify(valid))
    assert.equal(loadSiteConfig().brand.name, 'Beispielshop')

    assert.equal(resolveSiteAsset('logo.svg')?.headers['Content-Type'], 'image/svg+xml')
    assert.equal(resolveSiteAsset('site.json'), null) // liegt im Ordner, steht aber nicht in der Konfig
    assert.equal(resolveSiteAsset('../site.json'), null)
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
  console.log('ok: gültige Datei geladen, alle Fehler mit Pfad gemeldet, Assets nur per Whitelist')
}

demo()
