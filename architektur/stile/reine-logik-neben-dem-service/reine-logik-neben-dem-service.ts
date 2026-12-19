/*
 * Reine Logik in eigener Datei, Service sammelt nur Fakten
 * Wozu:      Geschäftsregeln ("wann wird eine Bestellung angehalten?") sollen ohne Datenbank und ohne
 *            Framework testbar und an einer Stelle lesbar sein. Die Regel liegt deshalb als reine
 *            Funktion in einer eigenen Datei; der Service daneben beschafft nur die Eingaben.
 *            Lauffähige Kleinfassung; die Erklärung der Architektur steht in
 *            reine-logik-neben-dem-service.md daneben.
 * Ablauf:    1. order-risk.ts: Typ Facts, Standard-Schwellen, reine Funktion holdReasons(facts, thresholds).
 *            2. order-risk.service.ts: liest Schwellen aus den Einstellungen (Standardwert als Rückfall),
 *               sammelt alle Fakten in EINER Abfrage und ruft die reine Funktion.
 *            3. order-risk.spec.ts: testet die Regeln direkt mit Objekten, ohne Mocks.
 *            4. Die Funktion liefert GRÜNDE (leere Liste = annehmen), nicht nur ja/nein.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-risk.ts, shop-risk.service.ts, shop-risk.spec.ts;
 *            YourBrand: backend/src/modules/core/shop/shop-risk.ts (gleicher Aufbau)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6). Datenbank und Einstellungen sind hier eingesetzte Funktionen.
 * Starten:   node reine-logik-neben-dem-service.ts
 * Geprüft:   ja, am 2026-11-15 mit node reine-logik-neben-dem-service.ts und tsc --noEmit --strict
 */

// ===================== order-risk.ts (keine Imports, kein I/O, keine Uhr, kein Zufall) =====================
// Schlüssel = Name der Systemeinstellung, Wert = Standard, falls nichts eingestellt ist.
const RISK_DEFAULTS = {
  hold_amount_cents: 15000,
  hold_orders_per_hour: 3,
  hold_card_accounts: 2,
} as const;

// Der Typ wird aus dem Objekt abgeleitet: die Schlüssel stehen nur an EINER Stelle. Kommt oben eine
// Schwelle dazu, verlangt der Compiler sie überall, wo RiskThresholds gebaut wird.
// (`as const` macht die Werte zu Literaltypen wie 15000; das Mapping weitet sie wieder auf number.)
type RiskThresholds = { [K in keyof typeof RISK_DEFAULTS]: number };

/** Alles, was die Regeln wissen müssen, als schlichte Werte. Keine Entity, keine Verbindung. */
interface RiskFacts {
  totalCents: number;
  priorCompleted: number; // abgeschlossene Bestellungen vorher
  ordersLastHour: number; // diese mitgezählt
  otherAccountsOnCard: number;
}

type HoldReason = 'amount_high' | 'new_buyer' | 'velocity' | 'card_reuse';

/**
 * Fakten rein, Gründe raus. Leere Liste = das System nimmt an.
 * Gründe statt boolean: der Mensch, der die angehaltene Bestellung prüft, sieht WARUM, und ein Test
 * kann genau eine Regel prüfen.
 */
function holdReasons(f: RiskFacts, t: RiskThresholds): HoldReason[] {
  const reasons: HoldReason[] = [];
  if (f.totalCents >= t.hold_amount_cents) reasons.push('amount_high');
  if (f.priorCompleted === 0 && f.totalCents >= t.hold_amount_cents) reasons.push('new_buyer');
  if (f.ordersLastHour >= t.hold_orders_per_hour) reasons.push('velocity');
  if (f.otherAccountsOnCard >= t.hold_card_accounts) reasons.push('card_reuse');
  return reasons;
}

// ===================== order-risk.service.ts (nur Beschaffung, keine Regel) =====================
/** Steht für den Einstellungs-Dienst: liefert den gespeicherten Wert oder den Rückfall. */
type GetNumber = (key: string, fallback: number) => Promise<number>;
/** Steht für dataSource.query(sql, params). */
type Query = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

class OrderRiskService {
  readonly #getNumber: GetNumber;
  readonly #query: Query;

  constructor(getNumber: GetNumber, query: Query) {
    this.#getNumber = getNumber;
    this.#query = query;
  }

  async thresholds(): Promise<RiskThresholds> {
    const keys = Object.keys(RISK_DEFAULTS) as (keyof RiskThresholds)[];
    const values = await Promise.all(keys.map((k) => this.#getNumber(k, RISK_DEFAULTS[k])));
    return Object.fromEntries(keys.map((k, i) => [k, values[i]])) as RiskThresholds;
  }

  async facts(order: { id: string; userId: string | null; buyerEmail: string; totalCents: number; cardFingerprint: string | null }): Promise<RiskFacts> {
    // Alle Fakten in einer Abfrage mit Unterabfragen: ein Roundtrip und ein konsistenter Stand.
    // Kniff: Gäste haben keine user_id. Ohne den Vergleich über lower(buyer_email) wäre jeder Gast
    // bei jeder Bestellung "neu".
    const same = `(CASE WHEN $1::uuid IS NOT NULL THEN o.user_id = $1
                        ELSE o.user_id IS NULL AND lower(o.buyer_email) = lower($2) END)`;
    const [row] = await this.#query(
      `SELECT
         (SELECT count(*) FROM orders o WHERE ${same} AND o.id <> $3 AND o.status = 'completed')::int AS prior_completed,
         (SELECT count(*) FROM orders o WHERE ${same} AND o.created_at > now() - interval '1 hour')::int AS last_hour,
         (SELECT count(DISTINCT coalesce(o.user_id::text, lower(o.buyer_email))) FROM orders o
           WHERE $4::text IS NOT NULL AND o.card_fingerprint = $4 AND NOT ${same})::int AS other_accounts`,
      [order.userId, order.buyerEmail, order.id, order.cardFingerprint],
    );
    return {
      totalCents: order.totalCents,
      priorCompleted: Number(row?.prior_completed ?? 0),
      ordersLastHour: Number(row?.last_hour ?? 0),
      otherAccountsOnCard: Number(row?.other_accounts ?? 0),
    };
  }

  /** Der einzige Ort, an dem beides zusammenkommt. */
  async check(order: Parameters<OrderRiskService['facts']>[0]): Promise<HoldReason[]> {
    return holdReasons(await this.facts(order), await this.thresholds());
  }
}

// ===================== order-risk.spec.ts (hier als Demo) =====================
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

async function main(): Promise<void> {
  // --- Regeln: kein Mock, keine DB, kein Framework. Ein Grundfall, pro Test eine Abweichung. ---
  const t: RiskThresholds = { ...RISK_DEFAULTS };
  const calm: RiskFacts = { totalCents: 2000, priorCompleted: 3, ordersLastHour: 1, otherAccountsOnCard: 0 };
  check(holdReasons(calm, t).length === 0, 'unauffällig -> annehmen');
  check(holdReasons({ ...calm, totalCents: 15000 }, t).join() === 'amount_high', 'genau an der Schwelle');
  check(holdReasons({ ...calm, totalCents: 14999 }, t).length === 0, 'knapp darunter');
  check(holdReasons({ ...calm, priorCompleted: 0 }, t).length === 0, 'Erstkäufer mit kleinem Betrag ist normal');
  check(holdReasons({ ...calm, priorCompleted: 0, totalCents: 20000 }, t).join() === 'amount_high,new_buyer', 'mehrere Gründe');
  check(holdReasons({ ...calm, ordersLastHour: 3 }, t).join() === 'velocity', 'Häufung');
  check(holdReasons(calm, { ...t, hold_orders_per_hour: 1 }).join() === 'velocity', 'Schwelle ist Eingabe, kein fester Wert');

  // --- Service: nur prüfen, dass er richtig beschafft und weiterreicht. ---
  const sqlSeen: string[] = [];
  const service = new OrderRiskService(
    async (key, fallback) => (key === 'hold_card_accounts' ? 1 : fallback), // eine Einstellung überschrieben
    async (sql, params) => {
      sqlSeen.push(sql);
      check(params[0] === null && params[1] === 'gast@example.com', 'Gast wird über die Mail zugeordnet');
      return [{ prior_completed: 2, last_hour: 1, other_accounts: 1 }];
    },
  );
  const thresholds = await service.thresholds();
  check(thresholds.hold_amount_cents === 15000 && thresholds.hold_card_accounts === 1, 'Standard + Überschreibung');
  const reasons = await service.check({ id: 'o1', userId: null, buyerEmail: 'gast@example.com', totalCents: 500, cardFingerprint: 'fp' });
  check(reasons.join() === 'card_reuse', `eingestellte Schwelle wirkt, war: ${reasons.join()}`);
  check(sqlSeen.length === 1, 'eine Abfrage für alle Fakten');
  console.log('ok');
}

main().catch((e) => {
  console.error(e);
  throw e;
});
