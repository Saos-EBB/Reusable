/*
 * ESM-only-Paket in Jest (CommonJS) per moduleNameMapper stubben
 *
 * Wozu:      Jest mit ts-jest läuft im CommonJS-Modus. Ein Paket, das nur als ESM ausgeliefert wird
 *            (hier als Beispiel `@nestjs/bullmq`), bricht dann schon beim Import ab
 *            ("Must use import to load ES Module" bzw. "Cannot use import statement outside a module"), obwohl
 *            der Test die Queue gar nicht benutzt. Unit-Tests prüfen nur die Logik, also wird das Paket
 *            für Jest auf diese Datei umgelenkt. Ihre Dekoratoren tun nichts.
 * Ablauf:    1. Diese Datei nach `test/stubs/nestjs-bullmq.ts` legen.
 *            2. In der Jest-Konfiguration (package.json, Block "jest") das Paket umlenken:
 *                 "rootDir": "src",
 *                 "moduleNameMapper": { "^@nestjs/bullmq$": "<rootDir>/../test/stubs/nestjs-bullmq.ts" }
 *               `^...$` ist wichtig: ohne Anker träfe das Muster auch Unterpfade und ähnlich benannte Pakete.
 *            3. Im Test die Klasse direkt mit `new` bauen und die Methode von Hand aufrufen:
 *                 const processor = new InvoiceProcessor(fakeMailer);
 *                 await processor.process({ data: { orderId: 'o1' } } as Job);
 *               Kein Nest-Testmodul, keine Queue, kein Redis.
 * Herkunft:  eigenes Projekt (privat): backend/test/stubs/nestjs-bullmq.ts, backend/package.json (Block "jest")
 * Braucht:   jest, ts-jest, typescript (geprüft mit jest 30, ts-jest 29, typescript 5.9)
 * Starten:   keine eigene Ausführung; die Datei wird von Jest anstelle des Pakets geladen (`npx jest`).
 * Geprüft:   ja, am 2026-11-16 in einem Temp-Projekt: Processor mit @Processor/@InjectQueue/@OnWorkerEvent,
 *            moduleNameMapper wie oben, `npx jest` grün. Gegenprobe mit einem ESM-only-Platzhalterpaket
 *            unter demselben Namen und ohne Mapper: "Must use import to load ES Module".
 *
 * Fallstricke:
 * - Der Stub muss JEDEN Namen exportieren, den der Produktivcode aus dem Paket importiert. Fehlt einer,
 *   ist er im Test `undefined`, und der Fehler kommt erst beim Auswerten des Dekorators
 *   ("... is not a function"). Nach einem neuen Import aus dem Paket hier nachziehen.
 * - Der Mapper gilt nur für die Unit-Tests. Integrationstests, die die Queue wirklich brauchen, laufen
 *   mit eigener Konfiguration ohne ihn (oder gleich außerhalb von Jest).
 * - Der Stub beweist nichts über die Queue-Anbindung selbst (Name der Queue, Wiederholungen,
 *   Ereignisse). Das muss ein Test mit echtem Redis oder der laufende Worker zeigen.
 * - Alternativen ohne Stub: Jest im ESM-Modus betreiben, das Paket per `transformIgnorePatterns`
 *   mit übersetzen, oder (laut Fehlermeldung von Jest 30) Node ab 24.9, das ESM per require laden kann.
 *   Die ersten beiden greifen tiefer in die Konfiguration ein; der Stub ist die kleinste Änderung.
 */

/** Dekorator-Fabrik, die nichts tut: `@Processor('queue')` → Aufruf liefert einen Dekorator, der nichts ändert. */
const noopDecorator = () => () => undefined;

export const Processor = noopDecorator;      // Klassen-Dekorator
export const OnWorkerEvent = noopDecorator;  // Methoden-Dekorator
export const InjectQueue = noopDecorator;    // Parameter-Dekorator

/** Basisklasse des Processors. Leer genügt: der Test ruft `process(job)` selbst auf. */
export class WorkerHost {}

/** Gleiche Form wie im Paket, falls ein Test einen Provider unter diesem Token bereitstellt. */
export const getQueueToken = (name?: string) => `BullQueue_${name ?? 'default'}`;

/** Wird in `@Module({ imports: [...] })` ausgewertet, sobald eine Moduldatei geladen wird. */
export const BullModule = {
  forRootAsync: () => ({ module: class BullRootStub {} }),
  registerQueue: () => ({ module: class BullQueueStub {} }),
};
