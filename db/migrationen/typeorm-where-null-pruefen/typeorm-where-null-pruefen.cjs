// typeorm: where-Werte finden, die null oder undefined sein können (vor dem Upgrade auf typeorm 1.x)
//
// Wozu:      typeorm 0.3 hat null/undefined in where-Objekten still übergangen: `update({ id: undefined }, …)` traf
//            ALLE Zeilen, `findOne({ where: { id: undefined } })` die erste beliebige. typeorm 1.x wirft stattdessen
//            (Standard von `invalidWhereValuesBehavior`). Bei hunderten Aufrufen sucht das Skript die gefährlichen,
//            statt jeden von Hand zu lesen.
// Ablauf:    1. Programm aus der tsconfig laden (mit strictNullChecks, sonst sieht man kein undefined).
//            2. Jeder Aufruf von find*/count*/exists*/update/delete/softDelete/restore/increment/decrement/sum/…
//               auf einem Repository oder EntityManager (beim EntityManager ist das 2. Argument das Kriterium).
//            3. In jedem where-Objekt (auch verschachtelt und in Arrays = ODER) jede Eigenschaft melden, deren Typ
//               null, undefined, any oder unknown enthält; ebenso Spreads und where-Variablen mit solchem Typ.
//            Danach jede Meldung ansehen: Literal mit `as any` ist harmlos, Wert aus Webhook/Eingabe absichern
//            (`if (!id) …`), optionale Filter nur setzen, wenn vorhanden.
// Grenze:    Sieht nur Typen. Ein als string getippter Wert, der zur Laufzeit fehlt, fällt nicht auf (wirft unter
//            typeorm 1 dann aber, statt still alles zu treffen). QueryBuilder-.where() ist von der Änderung nicht betroffen.
// Herkunft:  myWebLib, Upgrade S4 auf typeorm 1.1.3 (2026-12-03). Regel aus dem typeorm-Upgrade-Guide
//            (typeorm.io/docs/releases/1.0/upgrading-from-0.3, typeorm MIT). Eigener Code, TypeScript-Compiler-API.
// Braucht:   Node, `typescript` im Projekt (wird aus dem aktuellen Ordner aufgelöst).
// Starten:   im Backend-Ordner: node typeorm-where-null-pruefen.cjs tsconfig.json
// Geprüft:   ja, am 2026-12-03 an myWebLib: S4-Backend (NestJS, 180 Aufrufe) → 2 Funde, davon einer echt
//            (Stripe-Webhook: `update({ provider_subscription_id: stripeSub.id }, …)` mit `any`); S3-Backend 3 Aufrufe,
//            0 Funde. Nicht mit EntitySchema-Projekten oder ohne strictNullChecks.
const ts = require(require.resolve('typescript', { paths: [process.cwd()] }));
const path = require('path');
const cfgPath = path.resolve(process.argv[2]);
const cfg = ts.getParsedCommandLineOfConfigFile(cfgPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
const program = ts.createProgram(cfg.fileNames, cfg.options);
const checker = program.getTypeChecker();

// Methoden, deren erstes Argument direkt ein where ist bzw. die ein Options-Objekt mit where nehmen
const DIRECT = new Set(['findBy', 'findOneBy', 'findOneByOrFail', 'countBy', 'existsBy', 'findAndCountBy', 'sum', 'average', 'minimum', 'maximum', 'update', 'delete', 'softDelete', 'restore', 'increment', 'decrement']);
const OPTIONS = new Set(['find', 'findOne', 'findOneOrFail', 'count', 'exists', 'findAndCount', 'exist']);

function isRepoLike(expr) {
  const t = checker.getTypeAtLocation(expr);
  const name = (t.getSymbol()?.getName() ?? '') + ' ' + checker.typeToString(t);
  return /Repository|EntityManager|TreeRepository|SelectQueryBuilder/.test(name);
}

function nullable(node) {
  const t = checker.getTypeAtLocation(node);
  const parts = t.isUnion() ? t.types : [t];
  return parts.some((p) => p.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Any | ts.TypeFlags.Unknown));
}

const hits = [];
function checkWhere(obj, file) {
  const objs = ts.isArrayLiteralExpression(obj) ? obj.elements : [obj];
  for (const o of objs) {
    if (!ts.isObjectLiteralExpression(o)) {
      // Variable als where: Typ prüfen
      if (nullable(o)) hits.push([file, o, 'where-Variable kann null/undefined sein']);
      continue;
    }
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p)) {
        if (ts.isObjectLiteralExpression(p.initializer)) { checkWhere(p.initializer, file); continue; }
        if (nullable(p.initializer)) hits.push([file, p, `${p.name.getText()}: ${checker.typeToString(checker.getTypeAtLocation(p.initializer))}`]);
      } else if (ts.isShorthandPropertyAssignment(p)) {
        const t = checker.getTypeAtLocation(p.name);
        if (nullable(p.name)) hits.push([file, p, `${p.name.getText()}: ${checker.typeToString(t)}`]);
      } else if (ts.isSpreadAssignment(p)) {
        hits.push([file, p, 'Spread im where, von Hand prüfen']);
      }
    }
  }
}

for (const sf of program.getSourceFiles()) {
  if (sf.isDeclarationFile || sf.fileName.includes('node_modules') || /\.spec\.ts$|\/seeds\//.test(sf.fileName)) continue;
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.getText();
      if ((DIRECT.has(m) || OPTIONS.has(m)) && isRepoLike(n.expression.expression) && n.arguments.length) {
        // EntityManager: erstes Argument ist die Entity
        globalThis.__n = (globalThis.__n ?? 0) + 1;
        const isManager = /EntityManager/.test(checker.typeToString(checker.getTypeAtLocation(n.expression.expression)));
        const arg = n.arguments[isManager ? 1 : 0];
        if (arg) {
          if (DIRECT.has(m)) {
            // update/delete mit ID-Wert (kein Objekt): selbst prüfen
            if (ts.isObjectLiteralExpression(arg) || ts.isArrayLiteralExpression(arg)) checkWhere(arg, sf);
            else if (nullable(arg)) hits.push([sf, arg, `${m}(…) Kriterium kann null/undefined sein`]);
          } else if (ts.isObjectLiteralExpression(arg)) {
            const w = arg.properties.find((p) => p.name?.getText() === 'where');
            if (w && ts.isPropertyAssignment(w)) checkWhere(w.initializer, sf);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
for (const [sf, node, msg] of hits) {
  const { line } = sf.getLineAndCharacterOfPosition(node.getStart());
  console.log(`${path.relative(process.cwd(), sf.fileName)}:${line + 1}  ${msg}`);
}
console.error(`${hits.length} Stellen, ${globalThis.__n} Aufrufe geprüft`);
