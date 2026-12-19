/*
 * Öffentliche Endpunkte absichern: Honeypot, Drosselung pro Route, strikte Validierung (NestJS)
 *
 * Wozu:      Ein Formular ohne Login (Kontakt, Anfrage, Gast-Checkout) wird von Bots gefunden und geflutet.
 *            Drei billige Schichten halten den Großteil ab, ohne Captcha und ohne Menschen zu stören:
 *            verstecktes Köderfeld, Rate-Limit pro Route, Validierung, die unbekannte Felder ablehnt.
 * Ablauf:    1. Global: ThrottlerGuard als APP_GUARD mit großzügigem Grundlimit für alle Routen.
 *            2. Pro Route: @Throttle mit strenger Grenze (Formular 5/Stunde, Login 10/15 min),
 *               @SkipThrottle für Health, Webhooks, Medien.
 *            3. Global: ValidationPipe mit whitelist + forbidNonWhitelisted + transform.
 *            4. Honeypot: DTO hat ein Feld `website`, das im Formular unsichtbar ist. Ist es gefüllt,
 *               antwortet der Server wie bei Erfolg und speichert nichts.
 *            5. Nebenwirkungen (Bestätigungsmail, Alarm) dürfen die Anfrage nicht scheitern lassen.
 *            6. Bestätigungsmails pro EMPFÄNGER begrenzen (3 pro 24 h): das IP-Limit hilft nicht, wenn jemand
 *               von vielen IPs fremde Adressen einträgt und unseren Server als Mailbombe benutzt.
 *               Hier im Speicher (eine Instanz). Mehrere Instanzen: dieselben Grenzen atomar in SQL, dazu
 *               Gesamtlimit, Tageslimit und "kein Freitext in der Bestätigung" in *.mail-limits.sql.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-requests.service.ts, dto/request.dto.ts,
 *            shop.controller.ts, backend/src/modules/auth/auth.controller.ts, backend/src/app.module.ts, backend/src/main.ts
 * Braucht:   @nestjs/common + core + platform-express 12.5, @nestjs/throttler 6.7, class-validator, class-transformer,
 *            reflect-metadata. tsconfig: experimentalDecorators + emitDecoratorMetadata.
 * Starten:   npm i @nestjs/common @nestjs/core @nestjs/platform-express @nestjs/throttler class-validator class-transformer reflect-metadata rxjs
 *            tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop --skipLibCheck --outDir out oeffentliches-formular-absichern.ts
 *            node out/oeffentliches-formular-absichern.js
 * Geprüft:   ja, am 2026-11-22 mit genau diesen Befehlen (tsc --strict, dann node; Demo am Dateiende)
 *
 * Passendes Formularfeld im Frontend (nicht display:none per Inline-Style am Feld selbst, manche Bots
 * erkennen das; besser Wrapper aus dem Bild schieben, kein Autofill, nicht per Tab erreichbar):
 *   <div aria-hidden="true" style="position:absolute;left:-9999px">
 *     <input name="website" tabindex="-1" autocomplete="off">
 *   </div>
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { Body, Controller, Get, HttpCode, Injectable, Logger, Module, Post, RequestMethod, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SkipThrottle, Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

// ---- DTO: jede Länge begrenzt, sonst lädt jemand Megabytes in die Tabelle -------------------------
class CreateRequestDto {
    @Transform(trim) @IsString() @Length(2, 200)
    name!: string;

    @Transform(trim) @IsEmail()
    email!: string;

    @Transform(trim) @IsString() @Length(10, 4000)
    message!: string;

    // Honigtopf: bleibt bei Menschen leer (Feld ist versteckt), Bots füllen jedes Feld aus.
    // Muss im DTO stehen und gültig sein dürfen: mit forbidNonWhitelisted bekäme der Bot sonst ein 400
    // und wüsste, dass er das Feld weglassen muss.
    @IsOptional() @IsString() @MaxLength(200)
    website?: string;
}

class LoginDto {
    @IsEmail() email!: string;
    @IsString() @Length(1, 200) password!: string;
}

// ---- Service ---------------------------------------------------------------------------------------
@Injectable()
class MailService {
    fail = false; // nur für die Demo
    sent = 0;
    async sendConfirmation(_to: string): Promise<void> {
        if (this.fail) throw new Error('mail provider down');
        this.sent += 1;
    }
}

const MAILS_PER_RECIPIENT = 3;
const RECIPIENT_WINDOW_MS = 24 * 3_600_000;

@Injectable()
class RequestsService {
    private readonly logger = new Logger(RequestsService.name);
    readonly saved: CreateRequestDto[] = []; // steht für die Tabelle
    // Zähler pro Empfänger. Im Speicher reicht für EINE Instanz; sonst Redis: INCR mail:<adresse> + EXPIRE.
    // Bei vielen Adressen wächst die Map: im Projekt Redis oder regelmäßig abgelaufene Einträge löschen.
    private readonly sentTo = new Map<string, { count: number; since: number }>();

    constructor(private readonly mail: MailService) { }

    /** true, solange diese Adresse im Fenster noch Mails bekommen darf. */
    private allowMailTo(email: string, now = Date.now()): boolean {
        const key = email.toLowerCase();
        const entry = this.sentTo.get(key);
        if (!entry || now - entry.since > RECIPIENT_WINDOW_MS) {
            this.sentTo.set(key, { count: 1, since: now });
            return true;
        }
        entry.count += 1;
        return entry.count <= MAILS_PER_RECIPIENT;
    }

    async create(dto: CreateRequestDto): Promise<{ ok: true }> {
        // Bot hat das versteckte Feld ausgefüllt: gleiche Antwort wie bei Erfolg, nichts speichern, keine Mail.
        // Kein Fehler, kein anderer Statuscode: der Bot soll nichts haben, woran er lernen kann.
        if (dto.website) return { ok: true };

        this.saved.push(dto);
        // Über dem Empfänger-Limit: Anfrage trotzdem speichern (vielleicht ein echter Kunde), nur keine Mail.
        // Die Antwort bleibt gleich, sonst verrät sie, welche Adressen schon oft eingetragen wurden.
        if (!this.allowMailTo(dto.email)) {
            this.logger.warn(`confirmation for request #${this.saved.length} skipped: recipient limit`);
            return { ok: true };
        }
        // Die Anfrage ist gespeichert, also ist sie für den Kunden erfolgreich. Fällt der Mailanbieter aus,
        // nur loggen. (Im Log die ID, nicht die Adresse.)
        await this.mail.sendConfirmation(dto.email)
            .catch((err: Error) => this.logger.error(`confirmation for request #${this.saved.length}: ${err.message}`));
        return { ok: true };
    }
}

// ---- Controller ------------------------------------------------------------------------------------
@Controller('requests')
class RequestsController {
    constructor(private readonly requests: RequestsService) { }

    // Strenger als das globale Limit: kein Mensch schickt mehr als 5 Anfragen pro Stunde.
    // 'default' ist der Name des (einzigen) Throttlers aus forRoot; ttl in Millisekunden.
    @Throttle({ default: { ttl: 3_600_000, limit: 5 } })
    @Post()
    create(@Body() dto: CreateRequestDto) {
        return this.requests.create(dto);
    }
}

@Controller('auth')
class AuthController {
    // Wenige Versuche gegen Passwort-Raten. Zählt pro IP, ein Angreifer mit vielen IPs braucht zusätzlich
    // eine Sperre pro Konto.
    @Throttle({ default: { ttl: 15 * 60_000, limit: 10 } })
    @Post('login')
    @HttpCode(200)
    login(@Body() _dto: LoginDto) {
        return { ok: true };
    }
}

// Health, Webhooks (der Zahlungsanbieter kommt mit vielen Requests von wenigen IPs) und Medien nie drosseln.
@SkipThrottle()
@Controller('health')
class HealthController {
    @Get()
    health() {
        return { status: 'ok' };
    }
}

// ---- Modul -----------------------------------------------------------------------------------------
@Module({
    imports: [
        // Zähler liegen im Speicher des Prozesses. Das reicht bei EINER Instanz; bei mehreren zählt jede für sich
        // (Limit x Instanzen) -> dann Redis-Storage, siehe Eintrag rate-limit-mit-redis.
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    ],
    controllers: [RequestsController, AuthController, HealthController],
    providers: [
        MailService,
        RequestsService,
        // Als APP_GUARD gilt das Limit für jede Route, auch für die, bei denen man es vergessen hätte.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
})
class AppModule { }

export async function createApp(): Promise<NestExpressApplication> {
    const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error'] });
    // Hinter einem Reverse-Proxy Pflicht: sonst ist req.ip die Adresse des Proxys und alle Besucher teilen
    // sich ein Limit. Zahl = Anzahl der eigenen Proxys davor; nie blind `true` (dann ist X-Forwarded-For fälschbar).
    app.set('trust proxy', 1);
    app.useGlobalPipes(new ValidationPipe({
        whitelist: true,            // nur Felder mit Decorator kommen im DTO an
        forbidNonWhitelisted: true, // unbekannte Felder -> 400 statt stillem Wegwerfen (fängt auch Tippfehler im Frontend)
        transform: true,            // Body wird wirklich zur DTO-Instanz, @Transform/@Type greifen
    }));
    // /health ohne Prefix, damit Load-Balancer und Docker-Healthcheck einen festen Pfad haben.
    app.setGlobalPrefix('api/v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
    return app;
}

// ---------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------
async function demo() {
    const app = await createApp();
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const service = app.get(RequestsService);
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const valid = { name: '  Ada  ', email: 'ada@example.com', message: 'Ich hätte gern ein Angebot.' };

    // 1. normale Anfrage: gespeichert, Name getrimmt
    let res = await post('/api/v1/requests', valid);
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(service.saved.length, 1);
    assert.equal(service.saved[0].name, 'Ada');

    // 2. Honeypot gefüllt: dieselbe Antwort, aber nichts gespeichert
    res = await post('/api/v1/requests', { ...valid, website: 'http://spam.example.com' });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(service.saved.length, 1);

    // 3. unbekanntes Feld und zu kurzer Text -> 400
    assert.equal((await post('/api/v1/requests', { ...valid, isAdmin: true })).status, 400);
    assert.equal((await post('/api/v1/requests', { ...valid, message: 'kurz' })).status, 400);

    // 4. Mailanbieter fällt aus: Anfrage ist trotzdem erfolgreich und gespeichert
    app.get(MailService).fail = true;
    res = await post('/api/v1/requests', valid);
    assert.equal(res.status, 201);
    assert.equal(service.saved.length, 2);

    // 5. Das war der fünfte Treffer auf der Route (auch 400er und Honeypot zählen, der Guard läuft vor der Pipe):
    //    der sechste bekommt 429 mit Retry-After.
    res = await post('/api/v1/requests', valid);
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get('retry-after')) > 0);

    // 6. Empfänger-Limit, direkt am Service (das IP-Limit der Route ist ja schon erschöpft):
    //    1. und 4. haben die Adresse schon zweimal gezählt, also kommt von fünf weiteren nur noch eine Mail.
    app.get(MailService).fail = false;
    const mails = app.get(MailService);
    const before = mails.sent;
    for (let i = 0; i < 5; i++) await service.create({ ...valid, name: 'Ada', email: 'ADA@example.com' } as CreateRequestDto);
    assert.equal(mails.sent - before, 1, 'nur noch eine Mail bis zum Limit von 3');

    // 7. Andere Routen haben eigene Zähler; Health liegt außerhalb des Prefix und ohne Limit-Header
    assert.equal((await post('/api/v1/auth/login', { email: 'ada@example.com', password: 'x' })).status, 200);
    res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-ratelimit-limit'), null);
    assert.equal((await fetch(`${base}/api/v1/health`)).status, 404);

    await app.close();
    console.log('ok: Honeypot schluckt still, 400 bei unbekannten Feldern, 429 ab dem 6. Request, Health frei');
}

if (require.main === module) demo().catch((err) => { console.error(err); process.exit(1); });
