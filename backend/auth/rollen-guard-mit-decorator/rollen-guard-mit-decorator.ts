/*
 * Rollen-Guard über Metadaten-Decorator (`@Roles`) mit Vererbung owner → admin
 *
 * Wozu:      Welche Rolle eine Route verlangt, soll direkt an der Route stehen (`@Roles('admin')`) und nicht als
 *            if-Abfrage im Handler. Der Decorator hängt nur Metadaten an; ein Guard liest sie und entscheidet.
 * Ablauf:    1. `@Roles('admin')` = SetMetadata('roles', ['admin']) an Handler oder Controller-Klasse.
 *            2. `@UseGuards(JwtGuard, RolesGuard)`: JwtGuard setzt request.user, RolesGuard liest die Metadaten
 *               (Handler schlägt Klasse) und vergleicht mit request.user.role.
 *            3. Die Rolle `owner` erbt alles, was `admin` darf. Nur-Owner-Routen nehmen den OwnerGuard.
 *            4. `@RequiresPremium()` bündelt zwei Guards zu einem Decorator (Login + aktives Abo).
 * Herkunft:  YourBrand: backend/src/common/guards/roles.guard.ts, owner.guard.ts, premium.guard.ts,
 *            backend/src/common/decorators/roles.decorator.ts, requires-premium.decorator.ts,
 *            backend/migrations/001_baseline.sql (Index one_owner)
 * Braucht:   @nestjs/common 12, @nestjs/core 12, reflect-metadata, rxjs, typescript (geprüft mit Node 22.23, tsc 6).
 *            Decorators brauchen einen echten Compiler; `node datei.ts` (nur Typen entfernen) reicht hier nicht.
 * Starten:   npm i @nestjs/common @nestjs/core reflect-metadata rxjs
 *            tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs \
 *                --moduleResolution node10 --ignoreDeprecations 6.0 --skipLibCheck --types node --outDir out rollen-guard-mit-decorator.ts
 *            node out/rollen-guard-mit-decorator.js
 * Geprüft:   ja, am 2026-11-15 mit den Befehlen oben (zusätzlich --strict). Die Guards werden in der Demo direkt
 *            mit einem nachgebauten ExecutionContext aufgerufen, nicht über einen laufenden HTTP-Server.
 *
 * In der DB dazu: höchstens EIN Owner, per partiellem Unique-Index erzwungen (jede Zeile mit role = 'owner'
 * hat denselben Indexwert, also kann es nur eine geben):
 *   CREATE UNIQUE INDEX one_owner ON users (role) WHERE role = 'owner';
 */
import 'reflect-metadata';
import {
    applyDecorators, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Injectable,
    SetMetadata, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { strict as assert } from 'node:assert';

type Role = 'user' | 'admin' | 'owner';
type AuthUser = { sub: string; role: Role };

// ---- Decorator ------------------------------------------------------------------------------------------
const ROLES_KEY = 'roles';
/** Tut selbst nichts, legt nur ['admin', …] als Metadaten ab. Ohne RolesGuard an der Route ist es wirkungslos. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

// ---- Guards ---------------------------------------------------------------------------------------------
/** Platzhalter für den echten JwtGuard: prüft das Token und setzt request.user = { sub, role }. */
@Injectable()
export class JwtGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
        const request = context.switchToHttp().getRequest();
        if (!request.user) throw new UnauthorizedException('Kein Token vorhanden');
        return true;
    }
}

@Injectable()
export class RolesGuard implements CanActivate {
    constructor(private readonly reflector: Reflector) {}

    canActivate(context: ExecutionContext): boolean {
        // getAllAndOverride nimmt den ERSTEN Treffer der Liste: Handler vor Klasse. So setzt die Klasse
        // den Standard und eine einzelne Methode kann ihn überschreiben.
        // (getAllAndMerge würde beide Listen zusammenwerfen, das ist hier nicht gewollt.)
        const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [context.getHandler(), context.getClass()]);
        // Keine Metadaten = keine Rollen-Anforderung = durchlassen. Der RolesGuard allein schützt also
        // nichts; davor muss ein Guard stehen, der das Login erzwingt.
        if (!roles) return true;

        const user: AuthUser | undefined = context.switchToHttp().getRequest().user;
        if (user && roles.includes(user.role)) return true;
        // owner erbt alle Admin-Rechte, ohne dass jede Route @Roles('admin', 'owner') schreiben muss.
        if (user?.role === 'owner' && roles.includes('admin')) return true;
        throw new ForbiddenException('Keine Berechtigung');
    }
}

/** Für Routen, die NUR der Owner darf (Admins verwalten, Plattform-Einstellungen). Braucht keine Metadaten. */
@Injectable()
export class OwnerGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
        if (context.switchToHttp().getRequest().user?.role === 'owner') return true;
        throw new ForbiddenException('Keine Berechtigung');
    }
}

/** Abfrage "hat ein laufendes Abo". Im Projekt ein TypeORM-Repository; als SQL:
 *    SELECT 1 FROM subscriptions WHERE user_id = $1 AND status = 'active'
 *      AND (expires_at IS NULL OR expires_at > now()) LIMIT 1
 *  expires_at IS NULL = läuft unbefristet. Nur auf status zu prüfen reicht nicht, wenn der Status erst
 *  durch einen Webhook oder Cronjob auf 'expired' gesetzt wird. */
@Injectable()
export class SubscriptionLookup {
    private readonly active = new Map<string, Date | null>();
    set(userId: string, expiresAt: Date | null) {
        this.active.set(userId, expiresAt);
    }
    async hasActive(userId: string): Promise<boolean> {
        const expiresAt = this.active.get(userId);
        return expiresAt === null || (expiresAt !== undefined && expiresAt > new Date());
    }
}

@Injectable()
export class PremiumGuard implements CanActivate {
    constructor(private readonly subscriptions: SubscriptionLookup) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const userId: string = context.switchToHttp().getRequest().user?.sub;
        if (!(await this.subscriptions.hasActive(userId))) throw new ForbiddenException('Premium-Abo erforderlich.');
        return true;
    }
}

/** Zwei Guards hinter einem Namen. So kann niemand PremiumGuard ohne JwtGuard davor verwenden. */
export function RequiresPremium() {
    return applyDecorators(UseGuards(JwtGuard, PremiumGuard));
}

// ---- Verwendung -----------------------------------------------------------------------------------------
@Controller('admin')
@UseGuards(JwtGuard, RolesGuard) // Reihenfolge zählt: links zuerst. RolesGuard vor JwtGuard sähe nie einen user.
@Roles('admin') // Standard für den ganzen Controller
export class AdminController {
    @Get('reports')
    reports() {
        return [];
    }

    @Get('settings')
    @Roles('owner') // überschreibt die Klasse: hier reicht admin NICHT
    settings() {
        return {};
    }
}

@Controller('feed')
@UseGuards(JwtGuard, RolesGuard)
export class FeedController {
    @Get()
    list() {
        return []; // keine @Roles → jeder Eingeloggte
    }

    @Get('boost')
    @RequiresPremium()
    boost() {
        return { ok: true };
    }
}

// ---- Demo -----------------------------------------------------------------------------------------------
/** Nachbau dessen, was Nest einem Guard übergibt: Handler-Funktion, Klasse, Request. */
function contextFor(controller: new () => object, method: string, user?: AuthUser): ExecutionContext {
    const request = { user };
    return {
        getHandler: () => (controller.prototype as Record<string, unknown>)[method],
        getClass: () => controller,
        switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
}

async function main() {
    const roles = new RolesGuard(new Reflector());
    const allowed = (controller: new () => object, method: string, role: Role) => {
        try {
            return roles.canActivate(contextFor(controller, method, { sub: 'u1', role }));
        } catch (err) {
            assert.ok(err instanceof ForbiddenException);
            return false;
        }
    };

    // Klassen-Standard @Roles('admin'): admin ja, owner erbt, user nein.
    assert.deepEqual((['user', 'admin', 'owner'] as Role[]).map((r) => allowed(AdminController, 'reports', r)), [false, true, true]);
    // Methode überschreibt die Klasse: nur owner. Vererbung gilt nur owner → admin, nicht umgekehrt.
    assert.deepEqual((['user', 'admin', 'owner'] as Role[]).map((r) => allowed(AdminController, 'settings', r)), [false, false, true]);
    // Ohne Metadaten lässt der RolesGuard alles durch, sogar ohne user: deshalb JwtGuard davor.
    assert.equal(allowed(FeedController, 'list', 'user'), true);
    assert.equal(roles.canActivate(contextFor(FeedController, 'list')), true);
    assert.throws(() => new JwtGuard().canActivate(contextFor(FeedController, 'list')), UnauthorizedException);

    // Die Guards einer Route stehen als Metadaten unter '__guards__', in der Reihenfolge von @UseGuards.
    assert.deepEqual(Reflect.getMetadata('__guards__', AdminController), [JwtGuard, RolesGuard]);
    assert.deepEqual(Reflect.getMetadata('__guards__', FeedController.prototype.boost), [JwtGuard, PremiumGuard]);

    assert.equal(new OwnerGuard().canActivate(contextFor(AdminController, 'settings', { sub: 'u1', role: 'owner' })), true);
    assert.throws(() => new OwnerGuard().canActivate(contextFor(AdminController, 'settings', { sub: 'u1', role: 'admin' })), ForbiddenException);

    // Premium: aktiv mit offenem Ende, aktiv bis morgen, abgelaufen, gar kein Abo.
    const subscriptions = new SubscriptionLookup();
    subscriptions.set('forever', null);
    subscriptions.set('until-tomorrow', new Date(Date.now() + 86_400_000));
    subscriptions.set('expired', new Date(Date.now() - 1000));
    const premium = new PremiumGuard(subscriptions);
    const hasPremium = (sub: string) =>
        premium.canActivate(contextFor(FeedController, 'boost', { sub, role: 'user' })).then(() => true, () => false);
    assert.deepEqual(await Promise.all(['forever', 'until-tomorrow', 'expired', 'nobody'].map(hasPremium)), [true, true, false, false]);

    console.log('ok: Handler schlägt Klasse, owner erbt admin, ohne Metadaten offen, Premium geprüft');
}

main();
