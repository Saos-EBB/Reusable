/*
 * Discord-Bot: Prefix-Kommandos als Objekte in einer Registry-Map
 *
 * Wozu:      Statt einer wachsenden if/else-Kette im Message-Handler ist jedes Kommando ein Objekt in einer Map.
 *            Der Handler bleibt gleich, egal wie viele Kommandos es gibt; `!help` entsteht aus derselben Map
 *            und kann deshalb nie veralten.
 * Ablauf:    1. Command-Objekt: name, description, optional help(), execute(message, args).
 *            2. Registry: Map<name, Command>; ein neues Kommando ist eine Zeile.
 *            3. Handler: Bots und Nachrichten ohne Prefix ignorieren, Namen abschneiden, nachschlagen,
 *               mit einem zentralen try/catch ausführen.
 *            4. `help` liest die Map; Unterkommandos (`!music play ...`) verteilt eine zweite, lokale Map.
 * Herkunft:  eigenes Projekt (privat): tools/discord-bot/src/index.ts, src/registry.ts, src/types.ts, src/commands/music/index.ts
 * Braucht:   Für die Demo nichts. Für den echten Bot discord.js 14 (geprüft: Typen von 14.x) und ein Bot-Token.
 * Starten:   node discord-bot-command-registry.ts            (Demo mit nachgestellten Nachrichten)
 *            DISCORD_TOKEN=<token> node discord-bot-command-registry.ts   (echter Bot)
 * Geprüft:   ja, am 2026-11-15 mit node discord-bot-command-registry.ts (Demo) und tsc gegen discord.js;
 *            die Verbindung zu Discord selbst wurde nicht ausgeführt.
 */
import assert from "node:assert/strict";

const PREFIX = "!";

// Nur das, was Registry und Handler von einer Nachricht brauchen. Die `Message` von discord.js
// erfüllt das strukturell; so lässt sich alles ohne Discord testen.
export interface ChatMessage {
  content: string;
  author: { bot: boolean };
  reply(text: string): Promise<unknown>;
}

export interface Command {
  name: string;
  description: string; // eine Zeile für die Übersicht
  help?: () => string; // ausführlicher Text für `!help <name>`
  execute: (message: ChatMessage, args: string[]) => Promise<void>;
}

// ---------- Kommandos ----------

const ping: Command = {
  name: "ping",
  description: "Antwortet mit pong",
  execute: async (message) => {
    await message.reply("pong");
  },
};

// Unterkommandos: dieselbe Idee eine Ebene tiefer. Die Map bleibt lokal, nach außen ist `music`
// ein gewöhnliches Command. Hilfetext und "unbekannt"-Antwort leiten sich aus der Map ab.
const musicSubcommands = new Map<string, Command>([
  ["play", { name: "play", description: "Spielt einen Titel", execute: async (m, args) => void (await m.reply(`spiele ${args.join(" ")}`)) }],
  ["stop", { name: "stop", description: "Stoppt die Wiedergabe", execute: async (m) => void (await m.reply("gestoppt")) }],
]);

const music: Command = {
  name: "music",
  description: "Musik (Unterkommandos: !help music)",
  help: () => [...musicSubcommands.values()].map((s) => `\`${PREFIX}music ${s.name}\` — ${s.description}`).join("\n"),
  execute: async (message, args) => {
    const sub = musicSubcommands.get(args[0]?.toLowerCase() ?? "");
    if (!sub) {
      await message.reply(`Unbekanntes Unterkommando. Siehe \`${PREFIX}help music\`.`);
      return;
    }
    await sub.execute(message, args.slice(1));
  },
};

// ---------- Registry ----------

export const commands = new Map<string, Command>();
for (const command of [ping, music]) commands.set(command.name, command);

// `help` wird nach den anderen angelegt, weil es die Map liest, und trägt sich dann selbst ein.
const help: Command = {
  name: "help",
  description: "Zeigt alle Befehle — !help [befehl]",
  execute: async (message, args) => {
    const target = args[0];
    if (target) {
      const command = commands.get(target);
      if (!command) {
        await message.reply(`Unbekannter Befehl \`${target}\`.`);
        return;
      }
      await message.reply(command.help?.() ?? `**${PREFIX}${command.name}** — ${command.description}`);
      return;
    }
    const lines = [...commands.values()].map((c) => `\`${PREFIX}${c.name}\` — ${c.description}`);
    await message.reply(lines.join("\n"));
  },
};
commands.set(help.name, help);

// ---------- Handler ----------

export async function handleMessage(message: ChatMessage): Promise<void> {
  // Bots zuerst ignorieren: sonst antwortet der Bot auf sich selbst oder auf andere Bots (Endlosschleife).
  if (message.author.bot) return;
  if (!message.content.startsWith(PREFIX)) return;

  // /\s+/ statt " ": doppelte Leerzeichen und Zeilenumbrüche ergeben sonst leere Argumente.
  const [name, ...args] = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = commands.get(name.toLowerCase());
  if (!command) return; // unbekannt: schweigen, das Prefix nutzen oft auch andere Bots

  try {
    await command.execute(message, args);
  } catch (error) {
    // Ein Fehler in einem Kommando darf den Prozess nicht beenden. Details ins Log, nicht in den Chat.
    console.error(`command ${name} failed:`, error);
    await message.reply("Das hat nicht geklappt, bitte noch einmal versuchen.").catch(() => {});
  }
}

// ---------- Anbindung an discord.js ----------

async function startBot(token: string): Promise<void> {
  const { Client, GatewayIntentBits } = await import("discord.js");
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      // Ohne MessageContent ist `message.content` leer. Der Intent muss zusätzlich im
      // Developer-Portal (Bot → Privileged Gateway Intents) eingeschaltet sein.
      GatewayIntentBits.MessageContent,
      // GuildVoiceStates nur, wenn der Bot Sprachkanälen beitritt (Musik).
    ],
  });
  client.once("clientReady", (c) => console.log(`bereit als ${c.user.tag}`));
  client.on("messageCreate", (message) => void handleMessage(message));
  await client.login(token);
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  const send = async (content: string, bot = false): Promise<string[]> => {
    const replies: string[] = [];
    await handleMessage({ content, author: { bot }, reply: async (text) => void replies.push(text) });
    return replies;
  };

  assert.deepEqual(await send("!ping"), ["pong"]);
  assert.deepEqual(await send("!ping", true), []); // Bot-Nachricht
  assert.deepEqual(await send("ping"), []); // kein Prefix
  assert.deepEqual(await send("!gibtsnicht"), []);
  assert.deepEqual(await send("!music   play  ein   lied"), ["spiele ein lied"]);
  assert.match((await send("!music tanz"))[0], /Unbekanntes Unterkommando/);

  const overview = (await send("!help"))[0];
  for (const name of commands.keys()) assert.ok(overview.includes(`!${name}`)); // Hilfe kommt aus der Map
  assert.match((await send("!help music"))[0], /!music play/);

  commands.set("boom", { name: "boom", description: "wirft", execute: async () => { throw new Error("kaputt"); } });
  const originalError = console.error;
  console.error = () => {}; // erwarteten Fehler nicht in die Demo-Ausgabe schreiben
  assert.deepEqual(await send("!boom"), ["Das hat nicht geklappt, bitte noch einmal versuchen."]);
  console.error = originalError;
  console.log("ok");
}

if (process.env.DISCORD_TOKEN) startBot(process.env.DISCORD_TOKEN);
else demo();
