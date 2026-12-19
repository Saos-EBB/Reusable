/*
 * Ein zod-Schema als einzige Quelle für Typ, Validierung und Formular, mit Herkunft an jedem Eintrag
 *
 * Wozu:      Die Form der Daten steht einmal da. Typ, Laufzeitprüfung, JSON-Schema (für LLM-Extraktion) und
 *            Formularoptionen werden abgeleitet. Jeder Eintrag trägt seine Herkunft; nur bestätigte Einträge
 *            dürfen in generierte Texte ("Halluzinationsbremse").
 * Ablauf:    1. Schemas definieren, Typen per z.infer.
 *            2. parse-Funktion mit safeParse und lesbarer Fehlerliste an jeder Grenze.
 *            3. Extrahierte Einträge starten mit bestaetigtAm: null, manuelle sind sofort bestätigt.
 *            4. Die Generierung filtert auf bestätigte Einträge.
 * Herkunft:  eigenes Projekt (privat): profile/schema.ts, profile/store.ts (parseGedaechtnis), llm/registry.ts
 * Braucht:   zod 4 (geprüft mit 4.6.7), Node 22
 * Starten:   npm i zod && node zod-schema-als-einzige-wahrheit.ts
 * Geprüft:   ja, am 2026-11-15 mit node zod-schema-als-einzige-wahrheit.ts (zod 4.6.7 in einem Temp-Ordner)
 */
import { z } from 'zod';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// ---------- Schema: die einzige Stelle, an der die Form steht ----------

// Herkunft hängt an JEDEM Eintrag. Ohne bestaetigtAm erreicht er nie einen generierten Text.
export const ProvenanceSchema = z.object({
  method: z.enum(['extracted', 'manual']),
  documentId: z.string().optional(),
  quote: z.string().max(500).optional(), // wörtliche Fundstelle, steht bei der Prüfung neben dem Eintrag
  confirmedAt: z.iso.datetime().nullable(),
});

// 'YYYY' oder 'YYYY-MM': Lebensläufe nennen selten den Tag, und einen zu erfinden wäre eine falsche Angabe.
// Praktisch: beide Formen lassen sich als Strings vergleichen ('2019' < '2019-03' < '2020').
const YearOrMonth = z.string().regex(/^\d{4}(-\d{2})?$/, 'Erwartet wird YYYY oder YYYY-MM');

// Die Liste steht als as-const-Array da, damit Formular und Schema dieselben Optionen benutzen.
export const SKILL_LEVELS = ['basic', 'advanced', 'expert'] as const;

export const SkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  level: z.enum(SKILL_LEVELS).optional(),
  provenance: ProvenanceSchema,
});

export const JobSchema = z
  .object({
    id: z.string().min(1),
    company: z.string().min(1),
    from: YearOrMonth,
    to: YearOrMonth.nullable(), // null = läuft noch
    provenance: ProvenanceSchema,
  })
  // Feldübergreifende Regel. path hängt die Meldung an ein Feld, sonst steht sie ohne Ort in der Fehlerliste.
  .refine(job => job.to === null || job.to >= job.from, { message: 'Ende liegt vor dem Beginn', path: ['to'] });

export const DocumentSchema = z.object({
  // Anfang des SHA-256 des Inhalts und zugleich der Dateiname. Nur Hex erlaubt: so kann über die id
  // kein "../" in einen Pfad gelangen.
  id: z.string().regex(/^[a-f0-9]{16}$/),
  fileName: z.string().min(1), // nur zur Anzeige, wird nie als Pfad benutzt
});

export const MemorySchema = z.object({
  version: z.literal(1),
  skills: z.array(SkillSchema).default([]),
  jobs: z.array(JobSchema).default([]),
  documents: z.array(DocumentSchema).default([]),
});

// Typen werden abgeleitet, nie daneben von Hand geschrieben: ein neues Feld ist eine Änderung, nicht drei.
export type Provenance = z.infer<typeof ProvenanceSchema>;
export type Skill = z.infer<typeof SkillSchema>;
export type Memory = z.infer<typeof MemorySchema>;

// ---------- Grenze: prüfen mit lesbarer Fehlermeldung ----------
export function parseMemory(raw: unknown): Memory {
  const result = MemorySchema.safeParse(raw);
  if (!result.success) {
    // Ein roher zod-Fehler ist ein JSON-Blob. Wer die Datei von Hand repariert, braucht "wo: was".
    const places = result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Daten passen nicht zum Schema: ${places}`);
  }
  return result.data;
}
// Dieselbe Funktion gehört auch VOR das Speichern: dann kann kein Programmteil eine kaputte Datei schreiben.

// ---------- Herkunft ----------
export const isConfirmed = (entry: { provenance: Provenance }) => entry.provenance.confirmedAt !== null;
// Von Hand Eingegebenes ist im Moment der Eingabe bestätigt: der Mensch sitzt ja davor.
export const manualProvenance = (now = new Date()): Provenance => ({ method: 'manual', confirmedAt: now.toISOString() });
export const extractedProvenance = (documentId: string, quote: string): Provenance =>
  ({ method: 'extracted', documentId, quote, confirmedAt: null });

export const documentId = (content: Buffer | string) => createHash('sha256').update(content).digest('hex').slice(0, 16);

// Die Stelle, an der die Bremse greift: die Generierung bekommt Unbestätigtes gar nicht erst zu sehen.
export function factsForGeneration(memory: Memory): string[] {
  return [
    ...memory.skills.filter(isConfirmed).map(s => `Skill: ${s.name}`),
    ...memory.jobs.filter(isConfirmed).map(j => `Station: ${j.company} (${j.from}–${j.to ?? 'heute'})`),
  ];
}

// ---------- Demo ----------
const docId = documentId('Inhalt des Lebenslaufs');
assert.match(docId, /^[a-f0-9]{16}$/);

const memory = parseMemory({
  version: 1,
  skills: [
    { id: 's1', name: 'TypeScript', level: 'advanced', provenance: manualProvenance() },
    // Vom Modell extrahiert und noch nicht angesehen: könnte erfunden sein.
    { id: 's2', name: 'Kubernetes', provenance: extractedProvenance(docId, 'Erfahrung mit Container-Orchestrierung') },
  ],
  jobs: [{ id: 'j1', company: 'Beispiel GmbH', from: '2019', to: '2021-06', provenance: manualProvenance() }],
});
assert.deepEqual(memory.documents, []); // Default aus dem Schema, nicht im Code nachgebaut

// Nur Bestätigtes kommt in den Text …
assert.deepEqual(factsForGeneration(memory), ['Skill: TypeScript', 'Station: Beispiel GmbH (2019–2021-06)']);
// … bis ein Mensch den Eintrag gegen das Zitat geprüft hat.
memory.skills[1].provenance.confirmedAt = new Date().toISOString();
assert.equal(factsForGeneration(parseMemory(memory)).length, 3);

// Fehler: alle Stellen auf einmal, je mit Pfad. Auch die Regel aus .refine und die Pfad-Sperre der id.
assert.throws(
  () => parseMemory({
    version: 1,
    skills: [{ id: 's1', name: '', level: 'guru', provenance: manualProvenance() }],
    jobs: [{ id: 'j1', company: 'X', from: '2021', to: '2019', provenance: manualProvenance() }],
    documents: [{ id: '../../etc/passwd', fileName: 'cv.pdf' }],
  }),
  (err: Error) => {
    for (const place of ['skills.0.name: ', 'skills.0.level: ', 'jobs.0.to: Ende liegt vor dem Beginn', 'documents.0.id: ']) {
      assert.ok(err.message.includes(place), `fehlt: ${place} in ${err.message}`);
    }
    return true;
  },
);
assert.throws(() => parseMemory({ version: 1, jobs: [{ id: 'j', company: 'X', from: '2021-03-01', to: null, provenance: manualProvenance() }] }), /YYYY oder YYYY-MM/);

// Abgeleitet statt doppelt gepflegt: JSON-Schema (als Vorgabe für eine LLM-Extraktion) und Formularoptionen.
const jsonSchema = z.toJSONSchema(SkillSchema) as { properties: Record<string, { enum?: string[] }>; required: string[] };
assert.deepEqual(jsonSchema.properties.level.enum, [...SKILL_LEVELS]);
assert.ok(jsonSchema.required.includes('name') && !jsonSchema.required.includes('level'));
const formFields = Object.keys(SkillSchema.shape).filter(key => key !== 'id' && key !== 'provenance');
assert.deepEqual(formFields, ['name', 'level']);

console.log('ok: Typ, Prüfung, JSON-Schema und Formularfelder aus einem Schema; Unbestätigtes bleibt draußen');
