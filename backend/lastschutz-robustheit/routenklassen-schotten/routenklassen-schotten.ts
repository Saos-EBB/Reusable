/*
 * Schotten für teure Routen: Kontingent pro Routenklasse (NestJS-Decorator + globaler Interceptor)
 *
 * Wozu:      Wenige teure Routen (Suche, Admin-Listen, Login mit bcrypt, Uploads) können eine Instanz so
 *            auslasten, dass auch die billigen Routen (Chat, Profil lesen) stehen. Wie Schotten im Schiff:
 *            jede Klasse bekommt ein eigenes Kontingent gleichzeitiger Requests; ist es voll, gibt es für
 *            DIESE Klasse sofort 503, alle anderen Routen laufen weiter.
 * Ablauf:    1. `@RouteClass('heavy')` hängt den Klassennamen als Metadatum an Handler oder Controller.
 *            2. Ein globaler Interceptor liest das Metadatum. Ohne Decorator: Route gilt als schnell, kein Kontingent.
 *            3. Kontingent voll -> 503 + Retry-After. Sonst hochzählen, Handler ausführen,
 *               in `finalize()` wieder herunterzählen.
 *            4. Zweite Stufe außerhalb des Codes: nginx schickt dieselben Klassen per Pfad auf eigene
 *               Instanzen (routenklassen-schotten.conf, routenklassen-schotten.yml).
 * Herkunft:  YourBrand: backend/src/common/route-class/route-class.decorator.ts, route-class.gate.ts,
 *            Begründung in backend/docs/architecture.md (Eintrag 2026-10-24)
 * Braucht:   @nestjs/common + core + platform-express 12.5, rxjs 7.8, reflect-metadata
 * Starten:   tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs --esModuleInterop --skipLibCheck --outDir out routenklassen-schotten.ts
 *            node out/routenklassen-schotten.js
 * Geprüft:   ja, am 2026-11-15 mit diesen Befehlen (tsc zusätzlich mit --strict)
 *
 * Grenze des Musters (darum Stufe 2): Das Gate begrenzt nur die ANZAHL gleichzeitiger teurer Requests.
 * Blockiert ein einzelner davon den Event-Loop (große JSON-Antwort serialisieren, synchrone CPU-Arbeit),
 * stehen trotzdem alle Routen der Instanz. Dagegen helfen nur eigene Prozesse/Instanzen für die Klasse.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {
    Controller, Get, Injectable, Module, ServiceUnavailableException, SetMetadata,
} from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { APP_INTERCEPTOR, NestFactory, Reflector } from '@nestjs/core';
import { finalize } from 'rxjs';
import type { Observable } from 'rxjs';

// ---- Decorator -------------------------------------------------------------------------------------
export type RouteClassName = 'heavy' | 'auth' | 'upload';

const ROUTE_CLASS = 'route_class';
export const RouteClass = (name: RouteClassName) => SetMetadata(ROUTE_CLASS, name);

// ---- Gate ------------------------------------------------------------------------------------------
// Grenzen per Env, damit sie sich je Instanzgruppe unterscheiden können (die heavy-Instanzen bekamen
// im Projekt GATE_HEAVY=8, alle anderen den Standard 4). Je Instanz, nicht clusterweit.
const LIMIT: Record<RouteClassName, number> = {
    heavy: Number(process.env.GATE_HEAVY) || 4,
    auth: Number(process.env.GATE_AUTH) || 8,
    upload: Number(process.env.GATE_UPLOAD) || 2,
};

@Injectable()
export class RouteClassGate implements NestInterceptor {
    readonly inFlight: Record<RouteClassName, number> = { heavy: 0, auth: 0, upload: 0 };

    constructor(private readonly reflector: Reflector) { }

    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        // Handler vor Klasse: ein Decorator an der Methode überschreibt den am Controller.
        const cls = this.reflector.getAllAndOverride<RouteClassName | undefined>(ROUTE_CLASS, [
            context.getHandler(),
            context.getClass(),
        ]);
        if (!cls) return next.handle();

        if (this.inFlight[cls] >= LIMIT[cls]) {
            context.switchToHttp().getResponse().set('Retry-After', '2');
            throw new ServiceUnavailableException(`overloaded (${cls}), retry shortly`);
        }
        this.inFlight[cls]++;
        // finalize läuft bei Erfolg, Fehler UND Abbruch (Client trennt, Observable wird abbestellt).
        // Mit tap()/catchError() allein bliebe der Zähler bei Abbruch oben und das Kontingent liefe leer.
        return next.handle().pipe(finalize(() => { this.inFlight[cls]--; }));
    }
}

// ---- Verwendung ------------------------------------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Controller()
class DemoController {
    @RouteClass('heavy')
    @Get('search')
    async search() {
        await sleep(150); // steht für eine teure DB-Abfrage
        return { results: [] };
    }

    @RouteClass('heavy')
    @Get('broken')
    async broken() {
        await sleep(20);
        throw new Error('boom');
    }

    @Get('profile') // ohne Decorator: schnell, kein Kontingent
    profile() {
        return { name: 'ada' };
    }
}

@Module({
    controllers: [DemoController],
    providers: [
        // Global registrieren: eine neue teure Route braucht nur den Decorator.
        RouteClassGate,
        { provide: APP_INTERCEPTOR, useExisting: RouteClassGate },
    ],
})
class AppModule { }

// ---------------------------------------------------------------------------------------------
// Demo: heavy-Kontingent 4. Sieben gleichzeitige Suchen -> 4x 200, 3x 503; /profile bleibt frei.
// ---------------------------------------------------------------------------------------------
async function demo() {
    const app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const gate = app.get(RouteClassGate);

    const searches = Array.from({ length: 7 }, () => fetch(`${base}/search`));
    await sleep(50);
    assert.equal(gate.inFlight.heavy, 4);
    // Während das heavy-Kontingent voll ist, antwortet die schnelle Route normal
    assert.equal((await fetch(`${base}/profile`)).status, 200);

    const results = await Promise.all(searches);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 200, 503, 503, 503]);
    assert.equal(results.find((r) => r.status === 503)?.headers.get('retry-after'), '2');

    // Auch ein Handler, der wirft, gibt seinen Platz zurück
    assert.equal((await fetch(`${base}/broken`)).status, 500);
    await sleep(20);
    assert.equal(gate.inFlight.heavy, 0);

    await app.close();
    console.log('ok: 4 von 7 Suchen bedient, 3 abgeworfen, schnelle Route unberührt, Zähler wieder 0');
}

if (require.main === module) demo().catch((err) => { console.error(err); process.exit(1); });
