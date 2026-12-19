/*
 * Discord-Embeds: Längenlimits einhalten, DM mit Fallback
 *
 * Wozu:      Discord lehnt eine Nachricht komplett ab (HTTP 400), wenn ein Embed ein Limit überschreitet.
 *            Lange Listen müssen deshalb vor dem Senden gekürzt und auf mehrere Nachrichten verteilt werden.
 *            Private Zustellung (DM) scheitert, wenn der Empfänger DMs geschlossen hat; dann im Kanal antworten.
 * Ablauf:    1. Feldtext: ganze Zeilen übernehmen, solange sie passen; Platz für den Abschluss
 *               "+N weitere → Link" vorher reservieren.
 *            2. Embed bauen, Zeichen zählen; ist es zu groß, auf Kurzfassung mit Link zurückfallen.
 *            3. Embeds in Nachrichten packen: höchstens 10 Stück UND höchstens 6000 Zeichen je Nachricht.
 *            4. Per DM senden; nur den Fehler "DMs geschlossen" (Code 50007) abfangen, alles andere weiterwerfen.
 * Herkunft:  eigenes Projekt (privat): tools/discord-bot/src/commands/patchnotes/format.ts, deliver.ts
 * Braucht:   Für die Demo nichts. Im Bot: discord.js 14 (die Embed-Objekte hier haben die Form von APIEmbed
 *            und können direkt als `{ embeds: [...] }` gesendet werden).
 * Starten:   node discord-embed-limits-und-dm-fallback.ts
 * Geprüft:   ja, am 2026-11-15 mit node discord-embed-limits-und-dm-fallback.ts (Demo ohne Discord)
 */
import assert from "node:assert/strict";

// Limits laut Discord-Dokumentation (Embed Limits).
const LIMIT = {
  title: 256,
  description: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  total: 6000, // Summe aller Texte, über ALLE Embeds einer Nachricht
  embedsPerMessage: 10,
} as const;

// Fehlercode der Discord-API: "Cannot send messages to this user" (DMs geschlossen oder Bot blockiert).
const CANNOT_DM_USER = 50007;

export interface Embed {
  title?: string;
  url?: string;
  description?: string;
  fields?: Array<{ name: string; value: string }>;
  footer?: { text: string };
}

const cut = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max - 1) + "…");

// Ganze Zeilen statt hartem Abschneiden: ein mitten im Wort oder mitten in **fett** gekappter Text
// sieht kaputt aus und kann Markdown offen lassen.
export function fitLines(lines: string[], moreUrl: string, limit: number = LIMIT.fieldValue): string {
  const full = lines.join("\n");
  if (full.length <= limit) return full;

  // Der Abschluss wird mit der größtmöglichen Zahl vorab gebaut und sein Platz reserviert.
  // (Das Original reservierte pauschal 70 Zeichen; bei langen Links reichte das nicht.)
  const tail = (rest: number) => `\n_… +${rest} weitere → [alles lesen](${moreUrl})_`;
  const budget = limit - tail(lines.length).length;

  let out = "";
  let kept = 0;
  for (const line of lines) {
    const candidate = out ? `${out}\n${line}` : line;
    if (candidate.length > budget) break;
    out = candidate;
    kept++;
  }
  return out + tail(lines.length - kept);
}

// Zählt genau die Texte, die Discord für das 6000er-Limit zählt. Nicht JSON.stringify(embed).length
// nehmen (so das Original): das zählt Schlüssel, Anführungszeichen und URLs mit und verwirft zu früh.
export function embedLength(embed: Embed): number {
  let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.footer?.text.length ?? 0);
  for (const field of embed.fields ?? []) total += field.name.length + field.value.length;
  return total;
}

export function buildEmbed(input: {
  title: string;
  url: string;
  summary: string;
  sections: Array<{ name: string; lines: string[] }>;
}): Embed {
  const embed: Embed = {
    title: cut(input.title, LIMIT.title),
    url: input.url,
    description: cut(input.summary, LIMIT.description),
    fields: input.sections
      .filter((section) => section.lines.length > 0) // leerer Feldwert ist ebenfalls ein 400
      .slice(0, LIMIT.fields)
      .map((section) => ({ name: cut(section.name, LIMIT.fieldName), value: fitLines(section.lines, input.url) })),
  };
  if (embedLength(embed) <= LIMIT.total) return embed;
  // Jedes Feld passt für sich, zusammen sind sie zu viel: Kurzfassung mit Link statt eines Fehlers.
  return { title: embed.title, url: input.url, description: `${cut(input.summary, 200)}\n_Zu lang für Discord → [alles lesen](${input.url})_` };
}

// Gruppen bilden, die beide Nachrichtenlimits einhalten. Nur nach Anzahl zu teilen (10er-Blöcke)
// reicht nicht: schon zwei große Embeds zusammen können über 6000 Zeichen liegen.
export function chunkEmbeds(embeds: Embed[]): Embed[][] {
  const chunks: Embed[][] = [];
  let current: Embed[] = [];
  let size = 0;
  for (const embed of embeds) {
    const length = embedLength(embed);
    if (current.length > 0 && (current.length === LIMIT.embedsPerMessage || size + length > LIMIT.total)) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(embed);
    size += length;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

// Nur das Nötige von discord.js' Message: `message.author.send` schickt eine DM, `message.reply` in den Kanal.
interface Deliverable {
  author: { send(payload: { embeds: Embed[] }): Promise<unknown> };
  reply(text: string): Promise<unknown>;
}

export async function deliverByDm(message: Deliverable, embeds: Embed[]): Promise<"dm" | "channel"> {
  try {
    for (const chunk of chunkEmbeds(embeds)) await message.author.send({ embeds: chunk });
    return "dm";
  } catch (error) {
    // discord.js wirft DiscordAPIError mit numerischem `code`. Nur diesen einen Fall behandeln:
    // Netzfehler, Rate-Limits oder ein 400 wegen eines Limits sollen sichtbar bleiben.
    if ((error as { code?: unknown }).code !== CANNOT_DM_USER) throw error;
    await message.reply("Ich konnte dir keine DM schicken. Bitte erlaube Direktnachrichten von Servermitgliedern.");
    return "channel";
  }
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  const url = "http://example.com/notes/1";
  const lines = Array.from({ length: 60 }, (_, i) => `**Punkt ${i + 1}** — eine Änderung mit etwas Beschreibungstext`);

  const short = fitLines(lines.slice(0, 3), url);
  assert.equal(short, lines.slice(0, 3).join("\n")); // passt: unverändert

  const fitted = fitLines(lines, url);
  assert.ok(fitted.length <= LIMIT.fieldValue);
  const kept = fitted.split("\n").length - 1;
  assert.ok(fitted.endsWith(`+${60 - kept} weitere → [alles lesen](${url})_`));
  assert.ok(lines.includes(fitted.split("\n")[kept - 1])); // letzte übernommene Zeile ist vollständig

  const normal = buildEmbed({ title: "Version 1.2", url, summary: "Kurz", sections: [{ name: "Neu", lines }, { name: "Leer", lines: [] }] });
  assert.equal(normal.fields?.length, 1);

  const huge = buildEmbed({ title: "Version 2.0", url, summary: "x".repeat(4000), sections: [{ name: "A", lines }, { name: "B", lines }, { name: "C", lines }] });
  assert.equal(huge.fields, undefined); // über 6000 → Kurzfassung
  assert.ok(embedLength(huge) < 400);

  const small: Embed = { title: "klein", description: "y".repeat(100) };
  const big: Embed = { title: "groß", description: "y".repeat(3500) };
  assert.deepEqual(chunkEmbeds(Array(23).fill(small)).map((c) => c.length), [10, 10, 3]);
  assert.deepEqual(chunkEmbeds([big, big, small]).map((c) => c.length), [1, 2]); // Zeichenlimit trennt früher

  const sent: number[] = [];
  const replies: string[] = [];
  const open: Deliverable = { author: { send: async (p) => void sent.push(p.embeds.length) }, reply: async (t) => void replies.push(t) };
  assert.equal(await deliverByDm(open, Array(12).fill(small)), "dm");
  assert.deepEqual(sent, [10, 2]);

  const closed: Deliverable = { author: { send: async () => { throw Object.assign(new Error("Cannot send messages to this user"), { code: 50007 }); } }, reply: open.reply };
  assert.equal(await deliverByDm(closed, [small]), "channel");
  assert.equal(replies.length, 1);

  const broken: Deliverable = { author: { send: async () => { throw Object.assign(new Error("Missing Access"), { code: 50001 }); } }, reply: open.reply };
  await assert.rejects(deliverByDm(broken, [small]), /Missing Access/);
  console.log("ok");
}

demo();
