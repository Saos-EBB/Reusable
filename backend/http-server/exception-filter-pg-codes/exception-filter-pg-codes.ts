/*
 * Globaler Exception-Filter mit Postgres-Fehlercodes, Request-ID und abgestuften Log-Leveln
 *
 * Wozu:      Ohne eigenen Filter wird in NestJS jede Ausnahme, die keine HttpException ist, zur 500.
 *            Dazu gehören ganz normale Konflikte aus parallelen Requests (zwei Leute legen denselben Eintrag
 *            an → UNIQUE-Verletzung) und Abfragen, die das statement_timeout abbricht. Der Filter ordnet die
 *            bekannten Postgres-Codes passenden HTTP-Status zu und schreibt pro Fehler genau eine Logzeile.
 * Ablauf:    1. Middleware vergibt eine Request-ID (oder übernimmt sie vom Proxy, wenn sie harmlos aussieht)
 *               und setzt sie auch als Antwort-Header.
 *            2. @Catch() ohne Argument fängt alles.
 *            3. HttpException → Status und Text übernehmen. QueryFailedError → Code in PG_STATUS nachschlagen.
 *               Alles andere → 500 mit festem Text (keine Interna nach außen).
 *            4. Eine Zeile loggen: Request-ID | Methode Pfad | Status | User | Meldung.
 *               5xx = error mit Stack, 401/403/404/429 = debug, übrige 4xx = warn.
 *            5. Bei 503 durch Timeout `Retry-After` setzen; Antwort immer als {statusCode, error, message}.
 * Herkunft:  YourBrand: backend/src/common/filters/http-exception.filter.ts (+ .spec.ts),
 *            backend/src/main.ts (Request-ID-Middleware)
 * Braucht:   @nestjs/common, @nestjs/core, @nestjs/platform-express 12.x, typeorm (nur für QueryFailedError),
 *            reflect-metadata, rxjs. Decorators: tsc mit experimentalDecorators.
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop
 *              --skipLibCheck --outDir out exception-filter-pg-codes.ts && node out/exception-filter-pg-codes.js
 * Geprüft:   ja, am 2026-11-15 mit dem Befehl unter "Starten" (NestJS 12.5, typeorm 1.1, Node 22)
 */
import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  ArgumentsHost, BadRequestException, Catch, Controller, ExceptionFilter, Get, HttpException, HttpStatus,
  Logger, LoggerService, Module, NotFoundException,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NextFunction, Request, Response } from 'express'
import { QueryFailedError } from 'typeorm'

// Postgres-Fehler, die keine Serverfehler sind. Die Liste bewusst kurz halten: alles, was hier
// nicht steht, bleibt 500 und fällt damit auf.
const PG_STATUS: Record<string, { status: number; message: string }> = {
  '23505': { status: 409, message: 'Konflikt: Eintrag existiert bereits' }, // unique_violation
  '23503': { status: 409, message: 'Konflikt: verknüpfter Eintrag fehlt oder wird noch verwendet' }, // foreign_key_violation
  '23P01': { status: 409, message: 'Konflikt: Anfrage läuft bereits' }, // exclusion_violation
  '57014': { status: 503, message: 'Zeitlimit überschritten, bitte erneut versuchen' }, // query_canceled (statement_timeout)
}

// Erwartbar und von Clients ausgelöst (Token abgelaufen, Rate-Limit, Bots auf falschen Pfaden).
// Auf warn würden sie das Log genau dann fluten, wenn man es braucht.
const QUIET_STATUS = new Set([401, 403, 404, 429])

/**
 * Request-ID: Der Proxy darf eine mitgeben (dann findet man dieselbe ID in dessen Log), aber nur,
 * wenn sie einem engen Muster entspricht. Sonst schreibt jeder Client über den Header beliebigen
 * Text ins Log (Zeilenumbrüche, gefälschte Zeilen).
 */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const given = req.headers['x-request-id']
  const id = typeof given === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(given) ? given : randomUUID()
  req.headers['x-request-id'] = id
  res.setHeader('X-Request-Id', id)
  next()
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http')

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const req = http.getRequest<Request & { user?: { sub?: string } }>()
    const res = http.getResponse<Response>()

    const pg = exception instanceof QueryFailedError
      ? PG_STATUS[(exception.driverError as { code?: string } | undefined)?.code ?? '']
      : undefined

    let status = pg?.status ?? 500
    // Bei unbekannten Fehlern NIE exception.message ausgeben: darin stehen SQL, Pfade, Spaltennamen.
    let message: string | string[] = pg?.message ?? 'Internal server error'
    let error = HttpStatus[status] ?? 'Error'
    if (exception instanceof HttpException) {
      status = exception.getStatus()
      const body = exception.getResponse() // string oder { message, error, statusCode }
      const obj = typeof body === 'object' && body !== null ? (body as { message?: string | string[]; error?: string }) : {}
      message = typeof body === 'string' ? body : obj.message ?? exception.message
      error = obj.error ?? HttpStatus[status] ?? 'Error'
    }

    // Query-String abschneiden: darin landen Tokens, Mailadressen, Suchbegriffe.
    const path = (req.originalUrl ?? req.url).split('?')[0]
    const line = `req:${req.headers['x-request-id'] ?? '-'} | ${req.method} ${path} | ${status} | user:${req.user?.sub ?? '-'} | ${Array.isArray(message) ? message.join(', ') : message}`
    if (status >= 500) {
      // Nur hier der Stack; ohne ihn ist die Ursache einer 500 nur zu raten.
      this.logger.error(line, exception instanceof Error ? exception.stack : undefined)
    } else if (QUIET_STATUS.has(status)) {
      this.logger.debug(line)
    } else {
      this.logger.warn(line)
    }

    // Timeout heißt "gerade überlastet": Clients und Proxys sollen kurz warten statt sofort zu wiederholen.
    if (status === 503 && pg) res.setHeader('Retry-After', '2')
    res.status(status).json({ statusCode: status, error, message })
  }
}

// ---------------------------------------------------------------- Demo
const pgError = (code: string) =>
  new QueryFailedError('INSERT INTO items ...', [], Object.assign(new Error('pg: secret detail'), { code }))

@Controller()
class DemoController {
  @Get('dup') dup() { throw pgError('23505') }
  @Get('timeout') timeout() { throw pgError('57014') }
  @Get('other-db') otherDb() { throw pgError('42P01') }
  @Get('bad') bad() { throw new BadRequestException(['name must be a string']) }
  @Get('gone') gone() { throw new NotFoundException('Gibt es nicht') }
  @Get('boom') boom() { throw new TypeError('interner Zustand kaputt') }
}

@Module({ controllers: [DemoController] })
class AppModule {}

async function demo() {
  // Nests Logger hängt den Kontext ('Http') als letztes Argument an; bei error steht davor der Stack.
  const logged: { level: string; line: string; stack?: string }[] = []
  const capture = (level: string) => (line: string, ...rest: string[]) => {
    logged.push({ level, line, stack: rest.length > 1 ? rest[0] : undefined })
  }
  const logger: LoggerService = { log: capture('log'), error: capture('error'), warn: capture('warn'), debug: capture('debug') }

  const app = await NestFactory.create(AppModule, { logger })
  app.use(requestId) // vor allem anderen, damit jede Fehlerzeile die ID hat
  app.useGlobalFilters(new AllExceptionsFilter())
  await app.listen(0, '127.0.0.1')
  const url = await app.getUrl()
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const r = await fetch(url + path, { headers })
    return { status: r.status, headers: r.headers, body: (await r.json()) as { statusCode: number; error: string; message: unknown } }
  }
  logged.length = 0

  const dup = await get('/dup?token=geheim', { 'x-request-id': 'proxy-123' })
  assert.equal(dup.status, 409)
  assert.equal(dup.headers.get('x-request-id'), 'proxy-123')
  assert.deepEqual(logged.at(-1), { level: 'warn', line: 'req:proxy-123 | GET /dup | 409 | user:- | Konflikt: Eintrag existiert bereits', stack: undefined })

  const timeout = await get('/timeout')
  assert.equal(timeout.status, 503)
  assert.equal(timeout.headers.get('retry-after'), '2')

  const other = await get('/other-db')
  assert.equal(other.status, 500) // unbekannter Code bleibt Serverfehler
  assert.equal(other.body.message, 'Internal server error') // kein SQL nach außen

  const bad = await get('/bad')
  assert.deepEqual(bad.body, { statusCode: 400, error: 'Bad Request', message: ['name must be a string'] })

  const gone = await get('/gone')
  assert.equal(gone.status, 404)
  assert.equal(logged.at(-1)?.level, 'debug')
  const unknownRoute = await get('/nicht-da')
  assert.equal(unknownRoute.status, 404) // auch Nests eigene 404 läuft durch den Filter

  const boom = await get('/boom', { 'x-request-id': 'x | 200 | user:admin' }) // passt nicht zum Muster → neue UUID
  assert.equal(boom.status, 500)
  assert.match(boom.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/)
  assert.equal(logged.at(-1)?.level, 'error')
  assert.match(logged.at(-1)?.stack ?? '', /TypeError: interner Zustand kaputt/)

  await app.close()
  console.log('ok: Postgres-Codes zugeordnet, Log-Level abgestuft, Request-ID geprüft')
}

demo().catch((e) => { console.error(e); process.exit(1) })
