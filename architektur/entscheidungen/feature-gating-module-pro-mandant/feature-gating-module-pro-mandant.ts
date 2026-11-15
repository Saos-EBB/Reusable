/*
 * Module pro Mandant abschalten: bedingter Import plus globaler Guard als zweite Linie (NestJS)
 *
 * Wozu:      Ein Backend-Image, mehrere Mandanten mit unterschiedlichem Funktionsumfang. Abgeschaltetes soll
 *            sich verhalten, als gäbe es es nicht: keine Routen, keine Crons, 404.
 * Ablauf:    1. Tabelle Feature → Nest-Module; beim Start nur die aktiven in imports aufnehmen.
 *            2. Controller von Modulen, die immer geladen bleiben, mit @RequiresModule('x') markieren.
 *            3. FeatureGuard global registrieren (APP_GUARD): Markierung lesen, bei "aus" 404 werfen.
 *            4. Auth-Guard sitzt am Controller und läuft deshalb erst danach.
 * Herkunft:  YourBrand: backend/src/app.module.ts, backend/src/common/tenant/feature.guard.ts,
 *            requires-module.decorator.ts, feature.guard.spec.ts
 * Braucht:   @nestjs/common 11, @nestjs/core 11, @nestjs/platform-express 11, reflect-metadata, rxjs,
 *            TypeScript mit experimentalDecorators (Node allein kann Decorators nicht ausführen)
 * Starten:   npm i @nestjs/common @nestjs/core @nestjs/platform-express reflect-metadata rxjs @types/node
 *            tsc --target es2022 --module commonjs --experimentalDecorators --emitDecoratorMetadata \
 *                --skipLibCheck --types node --outDir out feature-gating-module-pro-mandant.ts
 *            node out/feature-gating-module-pro-mandant.js
 * Geprüft:   ja, am 2026-11-15 mit genau diesen Befehlen in einem Temp-Ordner (tsc 6, Node 22)
 */
import 'reflect-metadata';
import {
  CanActivate, Controller, DynamicModule, ExecutionContext, Get, Inject, Injectable, Module,
  NotFoundException, SetMetadata, Type, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { strict as assert } from 'node:assert';

// ---------- Mandanten-Config ----------
const FEATURES = ['chat', 'matching', 'shop'] as const;
type Feature = (typeof FEATURES)[number];
interface TenantConfig { slug: string; modules: Record<Feature, boolean> }
const TENANT_CONFIG = 'TENANT_CONFIG';

// ---------- Zweite Linie: Markierung + globaler Guard ----------
const REQUIRES_MODULE_KEY = 'requiresModule';
export const RequiresModule = (feature: Feature) => SetMetadata(REQUIRES_MODULE_KEY, feature);

@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, @Inject(TENANT_CONFIG) private readonly config: TenantConfig) {}

  canActivate(context: ExecutionContext): boolean {
    // Handler vor Klasse: eine einzelne Route kann zu einem anderen Feature gehören als ihr Controller.
    const feature = this.reflector.getAllAndOverride<Feature | undefined>(REQUIRES_MODULE_KEY, [context.getHandler(), context.getClass()]);
    if (!feature || this.config.modules[feature]) return true;
    // 404, nicht 403: von außen soll es aussehen wie ein Modul, das gar nicht importiert wurde.
    throw new NotFoundException();
  }
}

// Stellvertreter für den echten JWT-Guard. Sitzt am Controller, läuft also NACH dem globalen FeatureGuard.
@Injectable()
class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!context.switchToHttp().getRequest().headers.authorization) throw new UnauthorizedException();
    return true;
  }
}

// ---------- Feature-Module ----------
// Chat bleibt immer geladen (andere Module brauchen seine Dienste), seine Routen sperrt deshalb der Guard.
@RequiresModule('chat')
@UseGuards(AuthGuard)
@Controller('chat')
class ChatController { @Get() list() { return ['hello']; } }
@Module({ controllers: [ChatController] })
class ChatModule {}

// Matching und Shop brauchen keine Markierung: sind sie aus, existieren sie nicht.
@UseGuards(AuthGuard)
@Controller('matching')
class MatchingController { @Get() list() { return []; } }
@Module({ controllers: [MatchingController] })
class MatchingModule {}

@UseGuards(AuthGuard)
@Controller('shop')
class ShopController { @Get() list() { return []; } }
@Module({ controllers: [ShopController] })
class ShopModule {}

// ---------- Erste Linie: bedingter Import ----------
// Record<Feature, …> zwingt dazu, bei einem neuen Feature hier eine Zeile anzulegen.
// chat: [] ist Absicht (siehe oben), kein vergessener Eintrag.
const FEATURE_MODULES: Record<Feature, Type[]> = {
  chat: [],
  matching: [MatchingModule],
  shop: [ShopModule],
};

@Module({})
export class AppModule {
  // Im Original wird die Config beim Import der Datei aus tenants/<slug>/tenant.json gelesen; hier als
  // Parameter, damit die Demo zwei Mandanten nacheinander starten kann.
  static forTenant(config: TenantConfig): DynamicModule {
    const enabled = FEATURES.flatMap(f => (config.modules[f] ? FEATURE_MODULES[f] : []));
    return {
      module: AppModule,
      imports: [ChatModule, ...enabled],
      providers: [
        { provide: TENANT_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: FeatureGuard },
      ],
    };
  }
}

// ---------- Demo: der Smoke-Test ohne Login (404 = Modul aus, 401 = Modul an) ----------
async function statusCodes(config: TenantConfig): Promise<Record<string, number>> {
  const app = await NestFactory.create(AppModule.forTenant(config), { logger: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl();
    const result: Record<string, number> = {};
    for (const path of ['/chat', '/matching', '/shop']) result[path] = (await fetch(base + path)).status;
    result['/chat (mit Token)'] = (await fetch(`${base}/chat`, { headers: { authorization: 'Bearer demo' } })).status;
    return result;
  } finally {
    await app.close();
  }
}

async function main() {
  const full = await statusCodes({ slug: 'full', modules: { chat: true, matching: true, shop: true } });
  assert.deepEqual(full, { '/chat': 401, '/matching': 401, '/shop': 401, '/chat (mit Token)': 200 });

  const small = await statusCodes({ slug: 'small', modules: { chat: false, matching: false, shop: true } });
  // /chat: 404 vom Guard (Modul geladen), /matching: 404 vom Router (Modul nie importiert). Von außen gleich.
  assert.deepEqual(small, { '/chat': 404, '/matching': 404, '/shop': 401, '/chat (mit Token)': 404 });
  console.log('ok: 404 = Modul aus, 401 = Modul an; mit Token bleibt ein abgeschaltetes Modul 404');
}
main().catch(err => { console.error(err); process.exit(1); });
