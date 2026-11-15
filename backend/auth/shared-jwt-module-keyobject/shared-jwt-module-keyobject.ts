/*
 * Ein globales JWT-Modul mit Secret als `KeyObject`
 *
 * Wozu:      Zwei Dinge in einem Modul. (1) Statt `JwtModule.registerAsync({...})` in jedes Feature-Modul zu
 *            kopieren (im Projekt 14-mal), gibt es EIN `@Global()`-Modul; JwtService ist dann überall
 *            injizierbar. (2) Das Secret wird als KeyObject übergeben, nicht als String. jsonwebtoken 9
 *            versucht einen String bei JEDEM sign/verify zuerst als Public Key zu parsen, fängt die Ausnahme
 *            und baut erst dann den Secret-Key. Im Lasttest des Projekts waren das etwa 30 % der CPU einer Instanz.
 * Ablauf:    1. Secret beim Start einmal lesen und mit createSecretKey(Buffer.from(secret)) umwandeln.
 *            2. JwtModule damit registrieren, Modul als @Global() markieren und JwtModule exportieren.
 *            3. SharedJwtModule EINMAL im AppModule importieren. Feature-Module importieren nichts.
 * Herkunft:  YourBrand: backend/src/common/auth/shared-jwt.module.ts
 * Braucht:   @nestjs/common 12, @nestjs/core 12, @nestjs/jwt 12 (bringt jsonwebtoken 9 mit), reflect-metadata, rxjs
 *            (geprüft mit Node 22.23, tsc 6). Decorators brauchen einen echten Compiler.
 * Starten:   npm i @nestjs/common @nestjs/core @nestjs/jwt reflect-metadata rxjs
 *            tsc --experimentalDecorators --emitDecoratorMetadata --target es2022 --module commonjs \
 *                --moduleResolution node10 --ignoreDeprecations 6.0 --skipLibCheck --types node --outDir out shared-jwt-module-keyobject.ts
 *            JWT_SECRET=irgendein-langes-geheimnis-mit-32-zeichen node out/shared-jwt-module-keyobject.js
 * Geprüft:   ja, am 2026-11-15 mit den Befehlen oben (zusätzlich --strict); die Demo startet einen echten
 *            Nest-Anwendungskontext und misst String gegen KeyObject.
 */
import 'reflect-metadata';
import { Global, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { createSecretKey } from 'node:crypto';
import { strict as assert } from 'node:assert';

function jwtSecret(): string {
    const secret = process.env.JWT_SECRET; // im Projekt: configService.getOrThrow('JWT_SECRET')
    if (!secret || secret.length < 32) throw new Error('JWT_SECRET fehlt oder ist kürzer als 32 Zeichen');
    return secret;
}

@Global() // ohne @Global() müsste jedes Modul, das JwtService braucht, SharedJwtModule importieren
@Module({
    imports: [
        JwtModule.registerAsync({
            useFactory: () => ({
                // KeyObject statt String, siehe Kopf. Das Token ist dasselbe: gleiche Bytes, gleiche Signatur.
                // Buffer.from(secret) nimmt UTF-8, genau wie jsonwebtoken es mit dem String täte.
                secret: createSecretKey(Buffer.from(jwtSecret())),
                signOptions: { expiresIn: '15m' },
            }),
        }),
    ],
    exports: [JwtModule], // erst der Export macht JwtService für andere sichtbar
})
export class SharedJwtModule {}

// ---- Ein Feature-Modul, das JwtService benutzt, ohne irgendetwas zu importieren -------------------------
@Injectable()
export class TokenService {
    constructor(private readonly jwt: JwtService) {}

    issue(userId: string, role: string): string {
        return this.jwt.sign({ sub: userId, role });
    }

    read(token: string): { sub: string; role: string; exp: number } {
        // Fallstrick: Wer irgendwo noch `jwt.verify(token, { secret: process.env.JWT_SECRET })` schreibt,
        // umgeht das KeyObject und zahlt den Preis wieder. Ohne Optionen aufrufen.
        return this.jwt.verify(token);
    }
}

@Module({ providers: [TokenService], exports: [TokenService] }) // kein imports: [JwtModule…]
export class FeatureModule {}

@Module({ imports: [SharedJwtModule, FeatureModule] })
export class AppModule {}

// ---- Demo -----------------------------------------------------------------------------------------------
async function main() {
    process.env.JWT_SECRET ??= 'demo-secret-0123456789-0123456789-0123456789';
    const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
    const tokens = app.get(TokenService);

    const token = tokens.issue('u1', 'admin');
    const payload = tokens.read(token);
    assert.equal(payload.sub, 'u1');
    assert.equal(payload.role, 'admin');
    assert.ok(payload.exp - Math.floor(Date.now() / 1000) <= 15 * 60);
    assert.throws(() => tokens.read(token.slice(0, -2) + 'xx'));

    // Messung direkt mit jsonwebtoken (das benutzt @nestjs/jwt intern): gleiches Secret als String und als KeyObject.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const jsonwebtoken = require('jsonwebtoken') as { verify(token: string, secret: unknown): unknown };
    const asString = jwtSecret();
    const asKey = createSecretKey(Buffer.from(asString));
    assert.deepEqual(jsonwebtoken.verify(token, asString), jsonwebtoken.verify(token, asKey)); // austauschbar
    const time = (secret: unknown) => {
        const start = process.hrtime.bigint();
        for (let i = 0; i < 20_000; i++) jsonwebtoken.verify(token, secret);
        return Number(process.hrtime.bigint() - start) / 1e6;
    };
    time(asKey); // einmal warm laufen
    const msString = time(asString);
    const msKey = time(asKey);
    assert.ok(msKey < msString, `KeyObject sollte schneller sein (${msKey.toFixed(0)} ms gegen ${msString.toFixed(0)} ms)`);

    await app.close();
    console.log(`ok: 20000 × verify – String ${msString.toFixed(0)} ms, KeyObject ${msKey.toFixed(0)} ms`);
}

main();
