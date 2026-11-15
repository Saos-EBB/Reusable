/*
 * Konfiguration beim Start validieren und laut scheitern
 * (Variante NestJS: Mandanten-Config mit Tier-Defaults und Modul-Abhängigkeiten)
 *
 * Wozu:      Dieselbe Codebasis läuft für mehrere Mandanten. `tenants/<slug>/tenant.json` legt Marke, Farben,
 *            Tarif (Tier) und Module fest. Über das reine Feld-Schema hinaus gibt es hier drei Dinge, die ein
 *            Schema nicht ausdrückt: Der Tarif bestimmt, welche Module an sind (einzeln überschreibbar),
 *            Module hängen voneinander ab, und Farbwerte landen später als CSS im Browser.
 * Ablauf:    1. Feld-Schema mit class-validator (whitelist + forbidNonWhitelisted), Fehler flach mit Pfad.
 *            2. Zusatzprüfungen: Slug passt zum Ordner, Farb-Tokens nur `--color-*` mit Hex-Wert.
 *            3. Module auflösen: Defaults des Tiers, darüber die Einzel-Overrides aus der Datei.
 *            4. Abhängigkeiten zwischen Modulen gegen das AUFGELÖSTE Ergebnis prüfen.
 *            5. Alle Fehler in einer Meldung werfen → die App startet nicht.
 *            6. Vor der öffentlichen Ausgabe (GET /tenant) interne Felder entfernen.
 * Herkunft:  YourBrand: backend/src/common/tenant/tenant-config.schema.ts, tenant-config.loader.ts,
 *            tenant.types.ts, tenant-config.loader.spec.ts, tenants/_template/tenant.json, tenants/README.md
 * Braucht:   class-validator 0.15, class-transformer 0.5, reflect-metadata.
 *            Decorators: tsc mit experimentalDecorators + emitDecoratorMetadata.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop
 *              --skipLibCheck --outDir out konfigdatei-beim-start-validieren.nestjs-mandant.ts
 *              && node out/konfigdatei-beim-start-validieren.nestjs-mandant.js
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl unter "Starten" (class-validator 0.15.1, Node 22)
 */
import 'reflect-metadata' // Nest lädt das selbst; Seeds, Worker und Tests brauchen den Import
import assert from 'node:assert/strict'
import { plainToInstance, Type } from 'class-transformer'
import { IsBoolean, IsDefined, IsIn, IsObject, IsOptional, IsString, Length, Matches, ValidateNested, validateSync, type ValidationError } from 'class-validator'

// ---------------------------------------------------------------- Typen und Tabellen
export const MODULES = ['chat', 'matching', 'payments', 'shop'] as const
export type ModuleName = (typeof MODULES)[number]
export const TIERS = ['basic', 'plus', 'pro'] as const
export type Tier = (typeof TIERS)[number]

// Was ein Tarif mitbringt. Die Datei muss nur nennen, was davon abweicht.
const TIER_MODULES: Record<Tier, Record<ModuleName, boolean>> = {
  basic: { chat: true, matching: false, payments: false, shop: false },
  plus: { chat: true, matching: true, payments: false, shop: false },
  pro: { chat: true, matching: true, payments: true, shop: true },
}

// Abhängigkeiten als Daten statt als if-Kette. Der Grund steht dabei, sonst löscht sie jemand.
const REQUIRES: Partial<Record<ModuleName, { needs: ModuleName; why: string }[]>> = {
  matching: [{ needs: 'chat', why: 'ein Match legt eine Unterhaltung an' }],
  shop: [{ needs: 'payments', why: 'bezahlt wird über den Zahlungs-Webhook' }],
}

export interface TenantConfig {
  slug: string
  brand: { name: string; logo?: string }
  theme: { default: 'dark' | 'light'; tokens: Record<string, string> }
  tier: Tier
  modules: Record<ModuleName, boolean>
  seed?: string // intern: welcher Demo-Datensatz geladen wird
}
export type PublicTenantConfig = Omit<TenantConfig, 'seed'>

// ---------------------------------------------------------------- Schema (Rohform der Datei)
const FILE_NAME = /^[\w-]+\.[a-z0-9]+$/i // nur Dateiname, kein Pfad: die Assets liegen neben tenant.json
const SLUG = /^[a-z][a-z0-9-]{1,30}$/

class BrandSchema {
  @IsString() @Length(1, 60) name!: string
  @IsOptional() @Matches(FILE_NAME) logo?: string
}
class ThemeSchema {
  @IsIn(['dark', 'light']) default!: 'dark' | 'light'
  // class-validator kann die Einträge eines Record nicht prüfen; Inhalt siehe parseTenantConfig.
  @IsOptional() @IsObject() tokens?: Record<string, unknown>
}
class ModulesSchema {
  @IsOptional() @IsBoolean() chat?: boolean
  @IsOptional() @IsBoolean() matching?: boolean
  @IsOptional() @IsBoolean() payments?: boolean
  @IsOptional() @IsBoolean() shop?: boolean
}
class TenantSchema {
  // @IsDefined(): @ValidateNested() allein lässt einen fehlenden Pflichtblock ohne Fehler durch.
  @Matches(SLUG) slug!: string
  @IsDefined() @ValidateNested() @Type(() => BrandSchema) brand!: BrandSchema
  @IsDefined() @ValidateNested() @Type(() => ThemeSchema) theme!: ThemeSchema
  @IsIn(TIERS) tier!: Tier
  @IsOptional() @ValidateNested() @Type(() => ModulesSchema) modules?: ModulesSchema
  @IsOptional() @Matches(SLUG) seed?: string
}

// Die Werte werden als CSS-Variablen in die Seite geschrieben. Beliebiger Text wäre CSS-Injection
// (`red; } body { display:none`), deshalb nur bekannte Schlüsselform und nur Hex.
const TOKEN_KEY = /^--color-[a-z0-9-]+$/
const TOKEN_VALUE = /^#[0-9a-f]{3,8}$/i

function flatten(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => {
    const p = prefix ? `${prefix}.${e.property}` : e.property
    return [...Object.values(e.constraints ?? {}).map((m) => `${p}: ${m}`), ...flatten(e.children ?? [], p)]
  })
}

// ---------------------------------------------------------------- Laden
/** Reine Funktion, kein DI: auch Seeds und der Worker rufen sie auf. `expectedSlug` ist der Ordnername. */
export function parseTenantConfig(raw: unknown, expectedSlug: string): TenantConfig {
  const fail = (errors: string[]): never => {
    throw new Error(`Ungültige Tenant-Config "${expectedSlug}":\n  - ${errors.join('\n  - ')}`)
  }
  const schema = plainToInstance(TenantSchema, raw)
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) fail(['Erwartet wird ein Objekt'])

  // Ein Tippfehler im Schlüssel ("modlues") bricht den Start ab, statt still ignoriert zu werden:
  // Sonst liefe der Mandant mit den Tier-Defaults, und niemand merkt, dass der Override fehlt.
  const errors = flatten(validateSync(schema, { whitelist: true, forbidNonWhitelisted: true }))
  if (errors.length === 0) {
    // Kopierter Ordner mit vergessenem Slug: sonst liefe Mandant B mit der Identität von Mandant A.
    if (schema.slug !== expectedSlug) errors.push(`slug: "${schema.slug}" passt nicht zum Ordnernamen "${expectedSlug}"`)
    for (const [key, value] of Object.entries(schema.theme.tokens ?? {})) {
      if (!TOKEN_KEY.test(key)) errors.push(`theme.tokens: Key "${key}" muss --color-* sein`)
      if (typeof value !== 'string' || !TOKEN_VALUE.test(value)) errors.push(`theme.tokens.${key}: "${String(value)}" ist keine Hex-Farbe`)
    }
  }
  if (errors.length > 0) fail(errors)

  // Tier-Defaults, darüber nur die ausdrücklich gesetzten Overrides (undefined heißt "Default lassen").
  const modules = { ...TIER_MODULES[schema.tier] }
  for (const key of MODULES) {
    const override = schema.modules?.[key]
    if (override !== undefined) modules[key] = override
  }
  // Gegen das aufgelöste Ergebnis prüfen, nicht gegen die Datei: Die Kombination kann auch durch den
  // Tarif entstehen (z. B. Tier bringt matching mit, Datei schaltet chat ab).
  const depErrors = MODULES.flatMap((name) =>
    modules[name]
      ? (REQUIRES[name] ?? []).filter((d) => !modules[d.needs]).map((d) => `modules.${name} erfordert modules.${d.needs} (${d.why})`)
      : [],
  )
  if (depErrors.length > 0) fail(depErrors)

  return {
    slug: schema.slug,
    brand: { ...schema.brand },
    theme: { default: schema.theme.default, tokens: { ...((schema.theme.tokens ?? {}) as Record<string, string>) } },
    tier: schema.tier,
    modules,
    ...(schema.seed ? { seed: schema.seed } : {}),
  }
}

/** Für die öffentliche Route: Die Config geht an jeden Browser, interne Felder müssen vorher raus. */
export function toPublicTenantConfig(config: TenantConfig): PublicTenantConfig {
  const { seed: _seed, ...publicConfig } = config
  return publicConfig
}

/*
 * Laden aus der Datei wie in der Site-Variante: Pfad `${TENANT_DIR}/${TENANT}/tenant.json`, fehlende Datei
 * und kaputtes JSON mit eigener Meldung, Ergebnis im Modul merken, `isModuleEnabled(name)` liest daraus.
 * Im Root-Modul dann: `...(isModuleEnabled('shop') ? [ShopModule] : [])`.
 */

// ---------------------------------------------------------------- Demo
function demo() {
  const base = { slug: 'acme', brand: { name: 'Acme' }, theme: { default: 'dark' }, tier: 'plus' }
  const messageOf = (raw: unknown, slug = 'acme') => { try { parseTenantConfig(raw, slug); return '' } catch (e) { return (e as Error).message } }

  // Tier-Defaults ohne modules-Block
  assert.deepEqual(parseTenantConfig(base, 'acme').modules, { chat: true, matching: true, payments: false, shop: false })
  // Einzel-Override: nur payments dazu
  assert.deepEqual(parseTenantConfig({ ...base, modules: { payments: true } }, 'acme').modules,
    { chat: true, matching: true, payments: true, shop: false })

  // Abhängigkeiten: beide Verstöße in einer Meldung
  const deps = messageOf({ ...base, modules: { chat: false, shop: true } })
  assert.match(deps, /modules\.matching erfordert modules\.chat/) // matching kam aus dem Tier
  assert.match(deps, /modules\.shop erfordert modules\.payments/)

  assert.match(messageOf({ ...base, modlues: { shop: true } }), /modlues: property modlues should not exist/)
  assert.match(messageOf({ slug: 'acme', brand: { name: 'Acme' }, tier: 'plus' }), /theme: theme should not be null or undefined/)
  assert.match(messageOf(base, 'other'), /passt nicht zum Ordnernamen "other"/)
  assert.match(messageOf({ ...base, brand: { name: 'Acme', logo: '../../etc/passwd' } }), /brand\.logo/)

  const css = messageOf({ ...base, theme: { default: 'dark', tokens: { '--color-accent': 'red; } body { display: none', 'font-size': '#fff' } } })
  assert.match(css, /theme\.tokens\.--color-accent: .* ist keine Hex-Farbe/)
  assert.match(css, /Key "font-size" muss --color-\* sein/)

  const full = parseTenantConfig({ ...base, theme: { default: 'light', tokens: { '--color-accent': '#ff8800' } }, seed: 'demo' }, 'acme')
  assert.equal(full.seed, 'demo')
  assert.equal('seed' in toPublicTenantConfig(full), false)
  assert.deepEqual(toPublicTenantConfig(full).theme.tokens, { '--color-accent': '#ff8800' })
  console.log('ok: Tier-Defaults + Overrides, Abhängigkeiten, CSS-sichere Tokens, öffentliche Fassung')
}

demo()
