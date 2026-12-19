/*
 * Gefährliche Dev-Module nur per Umgebungsvariable laden
 *
 * Wozu:      Lokal will man sich ohne Passwort als beliebiger Demo-User anmelden. Dieselbe Route online wäre
 *            die Übernahme jedes Kontos. Eine Prüfung im Handler (`if (!dev) throw`) ist ein einzelnes `if`,
 *            das beim Umbauen verloren gehen kann. Hier ist der Dev-Login ein eigenes Modul, das ohne Flag
 *            gar nicht geladen wird: Die Routen existieren dann nicht (404), es gibt nichts zu umgehen.
 * Ablauf:    1. Alles Gefährliche in ein eigenes Modul (Controller + Provider), nichts davon im normalen Auth-Modul.
 *            2. Im Root-Modul: `...(process.env.DEV_LOGIN === 'true' ? [DevAuthModule] : [])` in `imports`.
 *            3. Produktion setzt das Flag in der Compose-Datei fest auf "false", unabhängig von der .env.
 *            4. Zweite Sicherung: DEV_LOGIN=true zusammen mit NODE_ENV=production bricht den Start ab.
 *               JWT_SECRET ist Pflicht (mindestens 32 Zeichen), ein Ersatzwert im Code fehlt bewusst.
 *            5. Start-Notbremsen an der öffentlichen Adresse statt an NODE_ENV (das Image setzt oft immer
 *               production): Testkasse nur bei PUBLIC_URL auf localhost, Stripe-Testkey online bricht den Start
 *               ab (außer bewusst STRIPE_TEST_MODE=true), Test-Webhooks (livemode false) werden online mit 200
 *               ignoriert.
 * Herkunft:  eigenes Projekt (privat): backend/src/app.module.ts, backend/src/modules/dev-auth/dev-auth.controller.ts,
 *            deploy/compose.yml, demo.sh; myWebLib: skeletons/s2-product/api/src/config.ts (Testkasse an
 *            PUBLIC_URL), skeletons/s3-shop/backend/src/modules/core/payment/stripe.service.ts (Testkey-Wächter),
 *            .../payment-webhook.controller.ts (livemode false mit 200 ignorieren)
 * Braucht:   @nestjs/common, core, platform-express, jwt (12.x), reflect-metadata, rxjs.
 *            Decorators: tsc mit experimentalDecorators.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop
 *              --skipLibCheck --outDir out dev-only-modul-per-env-flag.ts
 *              && JWT_SECRET=$(openssl rand -hex 32) node out/dev-only-modul-per-env-flag.js
 *            (Die Demo startet sich selbst zweimal als Kindprozess: einmal mit, einmal ohne DEV_LOGIN.)
 * Geprüft:   ja, am 2026-11-22 mit dem Befehl unter "Starten" (NestJS 11.2, Node 22); mit den Notbremsen erneut am
 *            2026-12-02 (tsc --strict, NestJS 11.1, Node 22.23)
 */
import 'reflect-metadata'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { Body, Controller, Get, Module, NotFoundException, Post } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'

const DEMO_USERS = [
  { id: 'u1', role: 'owner', nickname: 'boss' },
  { id: 'u2', role: 'user', nickname: 'kunde' },
]

// ---------------------------------------------------------------- das Dev-Modul
@Controller('auth')
class DevAuthController {
  constructor(private readonly jwt: JwtService) {}

  @Get('dev-users')
  users() {
    return DEMO_USERS
  }

  @Post('dev-login')
  login(@Body() body: { nickname?: string }) {
    const user = DEMO_USERS.find((u) => u.nickname === body?.nickname)
    if (!user) throw new NotFoundException('Demo-User nicht gefunden')
    const accessToken = this.jwt.sign({ sub: user.id, role: user.role }, { expiresIn: '7d' })
    // Der Dev-Login gibt das Token auch im Body zurück (bequem für curl und Skripte).
    // Der echte Login tut das nie: dort lebt es nur im httpOnly-Cookie.
    return { accessToken, user }
  }
}

@Module({ controllers: [DevAuthController] })
class DevAuthModule {}

// ---------------------------------------------------------------- Start-Notbremsen
/**
 * NODE_ENV allein taugt nicht als Signal "läuft online": viele Images setzen es IMMER auf production (auch lokal
 * im Compose-Stack), andere vergessen es online. Verlässlicher ist die öffentliche Adresse der App: zeigt
 * PUBLIC_URL nicht auf localhost, ist es online. Daran hängen alle Schalter, die online Schaden anrichten.
 */
export function isLocal(publicUrl: string | undefined): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(publicUrl ?? '')
}

export function assertSafeStart(env: NodeJS.ProcessEnv): void {
  const local = isLocal(env.PUBLIC_URL)
  // Beides: NODE_ENV=production ODER öffentliche Adresse verbietet den Dev-Login.
  if (env.DEV_LOGIN === 'true' && (env.NODE_ENV === 'production' || !local)) {
    throw new Error('DEV_LOGIN=true ist in Produktion verboten')
  }
  // Testkasse (Bestellen ohne Geld) nur, wenn die App auf localhost läuft.
  if (env.PAYMENTS === 'fake' && !local) {
    throw new Error('PAYMENTS=fake nur mit PUBLIC_URL auf localhost, Start abgebrochen')
  }
  // Stripe-Testkey online: Käufer "zahlen" mit Testkarten 4242…, die Ware geht trotzdem raus.
  // Probebetrieb mit Testkey nur bewusst per STRIPE_TEST_MODE=true.
  const key = env.STRIPE_SECRET_KEY ?? ''
  if (key.startsWith('sk_test_') && !local && env.STRIPE_TEST_MODE !== 'true') {
    throw new Error('STRIPE_SECRET_KEY ist ein Testkey (sk_test_) online, Live-Key eintragen oder STRIPE_TEST_MODE=true')
  }
}

/**
 * Im Webhook: Test-Ereignisse (livemode false) im Live-Betrieb nie als Zahlung werten. Mit 200 antworten und
 * ignorieren, sonst stellt Stripe drei Tage lang erneut zu. (Ein 400 wie in stripe-webhook-neutrale-events
 * schützt genauso, erzeugt aber Fehler-Alarme im Stripe-Dashboard.)
 */
export function ignoreTestEvent(event: { livemode: boolean }, env: NodeJS.ProcessEnv): boolean {
  return event.livemode === false && !isLocal(env.PUBLIC_URL) && env.STRIPE_TEST_MODE !== 'true'
}

// ---------------------------------------------------------------- das Root-Modul
// Läuft beim Laden der Datei, also vor dem ersten Request: falsch konfiguriert → kein Start.
assertSafeStart(process.env)
function jwtSecret(): string {
  const secret = process.env.JWT_SECRET
  // Ein Ersatzwert im Code wäre ein öffentlich bekanntes Secret: jeder könnte sich Owner-Tokens signieren.
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET fehlt oder ist kürzer als 32 Zeichen')
  return secret
}

@Module({
  imports: [
    JwtModule.register({ global: true, secret: jwtSecret() }),
    // Der Ausdruck läuft genau EINMAL, beim Laden dieser Datei. Folgen:
    // - process.env muss da schon gefüllt sein (node --env-file=.env, oder die Umgebung des Containers).
    //   Eine .env, die erst später im Bootstrap gelesen wird, kommt zu spät.
    // - Späteres Umschalten zur Laufzeit hat keine Wirkung; das ist gewollt.
    // - Streng gegen 'true' vergleichen: "false", "0" und "" sind als String alle truthy.
    ...(process.env.DEV_LOGIN === 'true' ? [DevAuthModule] : []),
  ],
})
class AppModule {}

/*
 * Produktion (deploy/compose.yml): fest verdrahtet, nicht `${DEV_LOGIN:-false}`. Sonst schaltet eine
 * vom lokalen Rechner mitkopierte .env den Demo-Login online ein.
 *
 *   environment:
 *     DEV_LOGIN: "false"
 */

// ---------------------------------------------------------------- Demo
async function probe() {
  const app = await NestFactory.create(AppModule, { logger: false })
  await app.listen(0, '127.0.0.1')
  const url = await app.getUrl()
  const list = await fetch(`${url}/auth/dev-users`)
  const login = await fetch(`${url}/auth/dev-login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nickname: 'boss' }),
  })
  const body = (await login.json()) as { accessToken?: string }
  console.log(JSON.stringify({ list: list.status, login: login.status, hasToken: typeof body.accessToken === 'string' }))
  await app.close()
}

function demo() {
  const spawn = (extra: NodeJS.ProcessEnv) => {
    // Ohne PUBLIC_URL gilt die App als online (sichere Seite), darum setzt die Demo eine lokale Adresse.
    const env: NodeJS.ProcessEnv = { ...process.env, PROBE: '1', JWT_SECRET: randomBytes(32).toString('hex'), PUBLIC_URL: 'http://localhost:3000' }
    delete env.DEV_LOGIN
    delete env.NODE_ENV
    Object.assign(env, extra)
    return spawnSync(process.execPath, [__filename], { env, encoding: 'utf8' })
  }
  const run = (devLogin: string | undefined) => {
    const out = spawn(devLogin === undefined ? {} : { DEV_LOGIN: devLogin })
    assert.equal(out.status, 0, out.stderr)
    return JSON.parse(out.stdout.trim().split('\n').at(-1)!)
  }
  assert.deepEqual(run('true'), { list: 200, login: 201, hasToken: true })
  // Ohne Flag gibt es die Routen nicht: 404 vom Router, kein Handler läuft.
  assert.deepEqual(run(undefined), { list: 404, login: 404, hasToken: false })
  assert.deepEqual(run('false'), { list: 404, login: 404, hasToken: false })
  assert.deepEqual(run('1'), { list: 404, login: 404, hasToken: false }) // nur genau 'true' zählt
  // Kein Start: Dev-Login in Produktion, fehlendes oder zu kurzes Secret.
  assert.match(spawn({ DEV_LOGIN: 'true', NODE_ENV: 'production' }).stderr, /in Produktion verboten/)
  assert.match(spawn({ JWT_SECRET: 'kurz' }).stderr, /JWT_SECRET fehlt/)
  // Ohne NODE_ENV, aber mit öffentlicher Adresse: ebenfalls kein Start.
  assert.match(spawn({ DEV_LOGIN: 'true', PUBLIC_URL: 'https://shop.example.com' }).stderr, /in Produktion verboten/)

  // Notbremsen direkt (ohne Kindprozess)
  const online = { PUBLIC_URL: 'https://shop.example.com' }
  assert.throws(() => assertSafeStart({ ...online, PAYMENTS: 'fake' }), /PAYMENTS=fake/)
  assert.doesNotThrow(() => assertSafeStart({ PUBLIC_URL: 'http://localhost:8080', PAYMENTS: 'fake', NODE_ENV: 'production' }),
    'lokal im production-Image: Testkasse erlaubt')
  assert.throws(() => assertSafeStart({ ...online, STRIPE_SECRET_KEY: 'sk_test_abc' }), /Testkey/)
  assert.doesNotThrow(() => assertSafeStart({ ...online, STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_TEST_MODE: 'true' }))
  assert.doesNotThrow(() => assertSafeStart({ ...online, STRIPE_SECRET_KEY: 'sk_live_abc' }))
  assert.equal(isLocal('http://localhost.example.com'), false, 'kein Präfix-Trick')
  assert.equal(ignoreTestEvent({ livemode: false }, online), true)
  assert.equal(ignoreTestEvent({ livemode: true }, online), false)
  assert.equal(ignoreTestEvent({ livemode: false }, { PUBLIC_URL: 'http://127.0.0.1:3000' }), false)
  console.log('ok: Dev-Routen existieren nur mit DEV_LOGIN=true, Notbremsen hängen an PUBLIC_URL')
}

if (process.env.PROBE) probe().catch((e) => { console.error(e); process.exit(1) })
else demo()
