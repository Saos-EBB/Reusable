/*
 * Hybride Dokumentsuche in Postgres: pgvector (HNSW) und Volltext, verschmolzen mit Reciprocal Rank Fusion
 * Wozu:      Fragen über eigene Dokumente (RAG) ohne zweite Datenbank. Die Vektorsuche findet Stellen mit
 *            ähnlicher Bedeutung, der Volltext findet die genauen Wörter (Nummern, Namen), die ein Embedding
 *            verwischt. Beide Listen werden per RRF zu einer gemischt. Wer was sehen darf, entscheidet das SQL
 *            in beiden Teilabfragen, nicht ein Filter danach.
 * Ablauf:    1. teile(): Text nach Absätzen trennen, bis `groesse` Zeichen zusammenpacken, zu lange Absätze an
 *               Leerraum teilen; jeder Chunk ab dem zweiten beginnt mit dem Ende des vorigen (Überlappung,
 *               an einer Wortgrenze abgeschnitten).
 *            2. legeChunksAn(): alle Chunks ohne Embedding in einem INSERT (unnest).
 *            3. embeddingsNachziehen(): batchweise WHERE embedding IS NULL holen, die injizierte embed-Funktion
 *               rufen, Dimension prüfen, schreiben. Bricht der Job ab, macht der nächste Lauf dort weiter.
 *            4. suche(): in EINER Transaktion SET LOCAL hnsw.iterative_scan = relaxed_order, dann
 *               Vektor-Abfrage (HNSW, Mindestähnlichkeit) und Volltext-Abfrage, beide mit SICHTBAR im WHERE.
 *            5. Volltext: plainto_tsquery verknüpft die Fragewörter mit UND; '&' -> '|' macht ein ODER daraus,
 *               sonst findet eine ganze Frage fast nie etwas. ts_rank bevorzugt Stellen mit mehr Wörtern.
 *            6. rrf(): Punkte = Summe 1/(60 + Rang) über beide Listen, die besten topK.
 * Herkunft:  myWebLib (Saos' eigener Code): module/wissen/src/index.ts (suche, verarbeite, mitVektor, legeChunksAn),
 *            module/wissen/src/chunks.ts (teile), module/wissen/sql/001.sql, module/wissen/sql/superuser.sql.
 *            pgvector (PostgreSQL License) nur als Extension genutzt. RRF mit k = 60 nach Cormack, Clarke,
 *            Büttcher (SIGIR 2009). Abweichungen vom Original: Embedding-Funktion als Parameter statt Ollama,
 *            Embeddings per unnest in einem UPDATE statt einzeln, Vektortreffer nach dem relaxed_order-Scan
 *            noch einmal streng nach Abstand sortiert (laut pgvector-README kann die Reihenfolge sonst leicht
 *            abweichen).
 * Braucht:   PostgreSQL 16 oder neuer mit pgvector >= 0.8 (z. B. Image pgvector/pgvector:pg16), Node >= 22.18 (führt .ts direkt
 *            aus), npm-Paket pg 8. Die search_path der Verbindung muss das Tabellen-Schema UND public enthalten,
 *            sonst findet Postgres den Operator <=> nicht.
 * Starten:   npm i pg && node --test hybrid-suche-pgvector-volltext-rrf.test.ts      (nur reine Funktionen)
 *            Mit Datenbank: psql -U postgres -f hybrid-suche-pgvector-volltext-rrf.superuser.sql, dann
 *            SNIPPET_DEMO=1 PGHOST=… PGPORT=… PGUSER=… PGPASSWORD=… PGDATABASE=… node --test hybrid-suche-pgvector-volltext-rrf.test.ts
 *            Der Test arbeitet nur im Schema demo_hybrid und löscht es am Ende; ein Import dieser Datei tut nichts.
 * Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben im Wegwerf-Container pgvector/pgvector:pg16
 *            (PostgreSQL 16.16, pgvector 1.0.0), Node 26.15, pg 8.23.1: 9 von 9 grün; tsc 7.0.2 --noEmit --strict grün.
 *            Gegenprobe: ohne SICHTBAR in der Volltext-Abfrage wird der Rechte-Test rot.
 *
 * Nicht gebaut: Anbindung an Ollama oder einen anderen Embedding-Dienst (embed ist ein Parameter), Reranker,
 * Rechte über RLS (hier ein WHERE mit Nutzer-ID und Recht "alle"; mit RLS siehe db/mandanten-rls).
 * Verwandt: llm/suche-rag/bm25-suche-deutsch-englisch (Volltext ohne Datenbank, mit Stemming und Komposita),
 * llm/suche-rag/kontext-packen-und-zitate-pruefen (die Treffer ins Modell und Zitate prüfen),
 * llm/benchmarks/suche-messen-statt-raten (ob der Vektorteil überhaupt etwas bringt, misst man, statt es anzunehmen).
 */
import type pg from 'pg';

export const RRF_K = 60;

export interface Treffer {
  id: string;
  dokument_id: string;
  titel: string;
  nr: number;
  text: string;
}

/** Bekommt Texte, liefert je Text einen Vektor (z. B. Ollama /api/embed, im Test feste Werte). */
export type EmbedFn = (texte: string[]) => Promise<number[][]>;

/** Wer fragt: eigene Dokumente, freigegebene und mit `alle` (Recht wie "wissen.alle") jedes. */
export interface Nutzer {
  id: string;
  alle: boolean;
}

/**
 * Text in Chunks teilen. Ein Chunk kann durch die Überlappung bis zu `groesse + ueberlappung + 2` Zeichen lang
 * werden; die Überlappung beginnt nie mitten in einem Wort.
 */
export function teile(text: string, groesse: number, ueberlappung: number): string[] {
  if (!(ueberlappung < groesse)) throw new RangeError('ueberlappung muss kleiner als groesse sein');
  const einheiten: string[] = [];
  for (const absatz of text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    let rest = absatz.trim();
    while (rest.length > groesse) {
      // Erst am letzten Leerzeichen, dann am letzten Zeilenumbruch, notfalls hart bei `groesse` teilen
      let stelle = rest.lastIndexOf(' ', groesse);
      if (stelle < groesse / 2) stelle = rest.lastIndexOf('\n', groesse);
      if (stelle < groesse / 2) stelle = groesse;
      einheiten.push(rest.slice(0, stelle).trim());
      rest = rest.slice(stelle).trim();
    }
    if (rest) einheiten.push(rest);
  }
  const inhalte: string[] = [];
  let aktuell = '';
  for (const e of einheiten) {
    if (aktuell && aktuell.length + 2 + e.length > groesse) {
      inhalte.push(aktuell);
      aktuell = e;
    } else aktuell = aktuell ? `${aktuell}\n\n${e}` : e;
  }
  if (aktuell) inhalte.push(aktuell);
  return inhalte.map((c, i) => {
    if (i === 0 || ueberlappung <= 0) return c;
    const vorher = inhalte[i - 1]!;
    let ende = vorher.slice(-ueberlappung);
    // Angeschnittenes erstes Wort weglassen: Überlappung ab dem ersten Leerraum
    if (vorher.length > ueberlappung) {
      const w = ende.search(/\s/);
      ende = w >= 0 ? ende.slice(w + 1) : '';
    }
    return ende ? `${ende}\n\n${c}` : c;
  });
}

/**
 * Reciprocal Rank Fusion: jede Liste gibt 1/(k + Rang) (Rang ab 1), Treffer in beiden Listen addieren sich.
 * Nur die Ränge zählen, nicht die Rohwerte: Kosinus-Abstand und ts_rank sind nicht vergleichbar.
 * Gleichstand: die Reihenfolge des ersten Auftretens (erst Liste 1, dann Liste 2) bleibt, sort ist stabil.
 */
export function rrf<T extends { id: string }>(listen: readonly (readonly T[])[], anzahl: number, k = RRF_K): T[] {
  const punkte = new Map<string, { t: T; p: number }>();
  for (const liste of listen) {
    liste.forEach((t, i) => {
      const e = punkte.get(t.id) ?? { t, p: 0 };
      e.p += 1 / (k + i + 1);
      punkte.set(t.id, e);
    });
  }
  return [...punkte.values()].sort((a, b) => b.p - a.p).slice(0, anzahl).map((e) => e.t);
}

/** pgvector-Textliteral; geht nur als Parameter rein ($n::public.vector), nie in den SQL-Text. */
const literal = (v: readonly number[]) => `[${v.join(',')}]`;

/** Sichtbar: fertig verarbeitet und (eigenes Dokument, freigegeben oder Recht "alle"). $1 = Nutzer-ID, $2 = alle. */
export const SICHTBAR = "d.status = 'fertig' AND (d.besitzer = $1 OR d.freigabe OR $2::boolean)";
const SPALTEN = 'c.id, c.dokument_id, d.titel, c.nr, c.text';

/**
 * Vektor-Abfrage. Der Filter steht im WHERE derselben Abfrage, die den HNSW-Index liest. Ohne iterative_scan
 * liefert der Index nur hnsw.ef_search (Standard 40) Kandidaten, der Filter wirft fremde weg, und es kommen
 * weniger als topK zurück, im schlimmsten Fall keiner. Die äußere Sortierung stellt die strenge Reihenfolge her.
 */
export const VEKTOR_SQL = `
  WITH roh AS MATERIALIZED (
    SELECT ${SPALTEN}, c.embedding <=> $3::public.vector AS abstand
      FROM chunk c JOIN dokument d ON d.id = c.dokument_id
     WHERE ${SICHTBAR} AND c.embedding IS NOT NULL AND 1 - (c.embedding <=> $3::public.vector) >= $4
     ORDER BY c.embedding <=> $3::public.vector
     LIMIT $5)
  SELECT id, dokument_id, titel, nr, text FROM roh ORDER BY abstand, id`;

/** Volltext-Abfrage: Fragewörter per ODER; Bindestrich-Nummern zerlegt der german-Parser in Frage und Text gleich. */
export const VOLLTEXT_SQL = `
  SELECT ${SPALTEN}
    FROM chunk c JOIN dokument d ON d.id = c.dokument_id,
         (SELECT replace(plainto_tsquery('german', $3)::text, '&', '|')::tsquery AS q) f
   WHERE ${SICHTBAR} AND c.tsv @@ f.q
   ORDER BY ts_rank(c.tsv, f.q) DESC, c.id
   LIMIT $4`;

export interface SuchOptionen {
  /** Im Original Standard 8. */
  topK?: number;
  /** Kosinus-Ähnlichkeit, ab der ein Vektortreffer zählt. Im Original Standard 0.5, technischer Wert, nicht gemessen. */
  minAehnlichkeit?: number;
}

/** `vektor` ist das Embedding der Frage (vorher mit derselben EmbedFn berechnet wie die Chunks). */
export async function suche(
  pool: pg.Pool,
  nutzer: Nutzer,
  frage: string,
  vektor: readonly number[],
  { topK = 8, minAehnlichkeit = 0.5 }: SuchOptionen = {},
): Promise<Treffer[]> {
  const c = await pool.connect();
  try {
    // SET LOCAL wirkt nur innerhalb einer Transaktion; ohne BEGIN wäre es eine Warnung ohne Wirkung.
    await c.query('BEGIN');
    // pgvector >= 0.8: der HNSW-Scan sucht weiter, bis nach dem Filter genug Zeilen da sind
    // (Obergrenze hnsw.max_scan_tuples, Standard 20000)
    await c.query('SET LOCAL hnsw.iterative_scan = relaxed_order');
    const vek = (await c.query<Treffer>(VEKTOR_SQL, [nutzer.id, nutzer.alle, literal(vektor), minAehnlichkeit, topK])).rows;
    const ft = (await c.query<Treffer>(VOLLTEXT_SQL, [nutzer.id, nutzer.alle, frage, topK])).rows;
    await c.query('COMMIT');
    return rrf([vek, ft], topK);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Dokument mit Chunks anlegen (Status `neu`, noch nicht durchsuchbar). Gibt die Dokument-ID zurück. */
export async function legeDokumentAn(
  pool: pg.Pool,
  d: { titel: string; besitzer: string; freigabe?: boolean; text: string },
  { groesse = 800, ueberlappung = 100 } = {},
): Promise<string> {
  const teile_ = teile(d.text, groesse, ueberlappung);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const id = (await c.query<{ id: string }>(
      'INSERT INTO dokument (titel, besitzer, freigabe) VALUES ($1, $2, $3) RETURNING id',
      [d.titel, d.besitzer, d.freigabe ?? false])).rows[0]!.id;
    await c.query(
      'INSERT INTO chunk (dokument_id, nr, text) SELECT $1, u.nr, u.text FROM unnest($2::int[], $3::text[]) AS u(nr, text)',
      [id, teile_.map((_, i) => i), teile_]);
    await c.query('COMMIT');
    return id;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Embeddings batchweise nachtragen, danach Status `fertig`. Falsche Dimension oder falsche Anzahl: `fehler`.
 * Läuft als Job; jeder Batch ist eine eigene kurze Transaktion, der Embedding-Aufruf liegt außerhalb.
 */
export async function embeddingsNachziehen(
  pool: pg.Pool,
  dokumentId: string,
  embed: EmbedFn,
  { batch = 16, dimension }: { batch?: number; dimension: number },
): Promise<'fertig' | 'fehler'> {
  const status = async (s: 'fertig' | 'fehler') => {
    await pool.query("UPDATE dokument SET status = $2 WHERE id = $1 AND status = 'neu'", [dokumentId, s]);
    return s;
  };
  for (;;) {
    const offen = (await pool.query<{ id: string; text: string }>(
      'SELECT id, text FROM chunk WHERE dokument_id = $1 AND embedding IS NULL ORDER BY nr LIMIT $2',
      [dokumentId, batch])).rows;
    if (offen.length === 0) break;
    const vektoren = await embed(offen.map((o) => o.text));
    if (vektoren.length !== offen.length || vektoren.some((v) => v.length !== dimension)) return status('fehler');
    await pool.query(
      `UPDATE chunk c SET embedding = u.v::public.vector
         FROM unnest($1::uuid[], $2::text[]) AS u(id, v) WHERE c.id = u.id`,
      [offen.map((o) => o.id), vektoren.map(literal)]);
  }
  return status('fertig');
}
