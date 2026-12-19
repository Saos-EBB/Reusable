/*
 * Discord-Musik: yt-dlp als Kindprozess, Warteschlange pro Server
 *
 * Wozu:      Ein Bot spielt Audio in einem Sprachkanal. Die Audiodaten holt `yt-dlp` als Kindprozess und
 *            schreibt sie auf stdout; dieser Stream geht direkt in den Voice-Player. Pro Server (Guild)
 *            gibt es eine eigene Warteschlange.
 * Ablauf:    1. Zustand pro Guild in einer Modul-Map: Audio-Ausgang, Queue, laufender Kindprozess.
 *            2. play: gibt es noch keinen Zustand, Kanal beitreten und ersten Titel starten; sonst anhängen.
 *            3. Titel starten = Kindprozess starten, stdout an den Player geben.
 *            4. Meldet der Player "Idle" (Stream zu Ende), kommt der nächste Titel aus der Queue.
 *            5. skip = Kindprozess beenden (der Rest folgt aus 4.), stop = Queue leeren, beenden, Kanal verlassen.
 * Herkunft:  eigenes Projekt (privat): tools/discord-bot/src/commands/music/play.ts, state.ts, skip.ts, stop.ts, add.ts
 * Braucht:   Für die Demo nichts. Im Bot: discord.js 14, @discordjs/voice 0.19, sodium-native (Sprachverschlüsselung),
 *            dazu im PATH: yt-dlp, ffmpeg (kodiert nach Opus) und deno (JS-Laufzeit für den YouTube-Extractor
 *            von yt-dlp; fehlt sie, startet der Stream und bleibt dann stehen).
 * Starten:   node discord-musik-mit-yt-dlp.ts   (Demo: Warteschlange mit Ersatz-Kindprozessen, ohne Discord)
 * Geprüft:   ja, am 2026-11-15 mit node discord-musik-mit-yt-dlp.ts (Queue, Skip, Stop mit echten Kindprozessen)
 *            und tsc gegen @discordjs/voice; der Discord-Teil (connectVoice, yt-dlp) wurde nicht ausgeführt.
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import assert from "node:assert/strict";
import type { VoiceBasedChannel } from "discord.js";

// Was die Warteschlange vom Sprachkanal braucht. Dahinter steckt im Bot @discordjs/voice (siehe
// connectVoice), in der Demo eine Attrappe. Die Queue-Logik kennt Discord dadurch nicht.
export interface AudioSink {
  play(stream: Readable): void;
  onIdle(listener: () => void): void; // Wiedergabe zu Ende (auch nach Abbruch des Streams)
  disconnect(): void;
}

interface GuildSession {
  sink?: AudioSink; // fehlt, solange der Beitritt zum Kanal noch läuft
  queue: string[];
  current?: ChildProcess;
  playing: boolean;
}

// Einzige Stelle, die yt-dlp kennt.
export function spawnYtDlp(query: string): ChildProcess {
  // spawn ohne Shell und mit festem Präfix: die Benutzereingabe kann weder Shell-Befehle noch
  // yt-dlp-Optionen einschleusen (ein Argument, das mit "ytsearch1:" beginnt, ist nie eine Option).
  return spawn("yt-dlp", [
    `ytsearch1:${query}`, // erster Suchtreffer
    "-o", "-", // Ausgabe nach stdout statt in eine Datei
    "-f", "bestaudio", // nur die Tonspur
    "--quiet",
  ]);
}

export function createMusic(spawnSource: (query: string) => ChildProcess = spawnYtDlp) {
  const sessions = new Map<string, GuildSession>();

  function advance(guildId: string, session: GuildSession): void {
    // stop() kann inzwischen aufgeräumt haben: der Idle-Rückruf kommt danach trotzdem noch.
    // Ohne diese Prüfung würde nach dem Verlassen des Kanals ein neuer Kindprozess starten.
    if (sessions.get(guildId) !== session) return;
    const query = session.queue.shift();
    if (query === undefined) {
      session.playing = false;
      session.current = undefined;
      return;
    }
    const child = spawnSource(query);
    session.current = child;
    session.playing = true;
    // stderr mitlesen: dort steht, warum nichts kommt (Geo-Sperre, fehlendes deno, kein Treffer).
    child.stderr?.on("data", (data: Buffer) => console.error("[source]", data.toString().trim()));
    // Ohne 'error'-Listener beendet ein fehlendes Programm (ENOENT) den ganzen Bot.
    child.on("error", (error) => {
      console.error("[source] start failed:", error.message);
      if (session.current === child) advance(guildId, session);
    });
    session.sink!.play(child.stdout!);
  }

  // connect wird nur aufgerufen, wenn der Bot noch nicht im Kanal ist.
  async function play(guildId: string, query: string, connect: () => Promise<AudioSink>): Promise<"playing" | "queued"> {
    const existing = sessions.get(guildId);
    if (existing) {
      existing.queue.push(query);
      // Queue war leergelaufen, Bot ist noch im Kanal: sofort starten. (Im Original blieb der Zustand
      // nach dem letzten Titel bestehen und jeder weitere Titel landete nur in der Queue.)
      if (existing.sink && !existing.playing) {
        advance(guildId, existing);
        return "playing";
      }
      return "queued";
    }

    // Zustand VOR dem await eintragen: zwei schnelle play-Aufrufe würden sonst beide beitreten.
    const session: GuildSession = { queue: [query], playing: false };
    sessions.set(guildId, session);
    let sink: AudioSink;
    try {
      sink = await connect();
    } catch (error) {
      sessions.delete(guildId); // sonst hängt die Guild für immer im Zustand "tritt gerade bei"
      throw error;
    }
    if (sessions.get(guildId) !== session) {
      sink.disconnect(); // während des Beitritts gestoppt
      return "queued";
    }
    session.sink = sink;
    sink.onIdle(() => advance(guildId, session));
    advance(guildId, session);
    return "playing";
  }

  // Kindprozess beenden genügt: stdout schließt, der Player wird Idle, advance() startet den nächsten.
  function skip(guildId: string): boolean {
    const session = sessions.get(guildId);
    if (!session?.current) return false;
    session.current.kill();
    return true;
  }

  function stop(guildId: string): boolean {
    const session = sessions.get(guildId);
    if (!session) return false;
    sessions.delete(guildId); // zuerst, damit der Idle-Rückruf nichts mehr startet
    session.queue.length = 0;
    session.current?.kill(); // sonst lädt yt-dlp im Hintergrund weiter
    session.sink?.disconnect();
    return true;
  }

  return { play, skip, stop, queueLength: (guildId: string) => sessions.get(guildId)?.queue.length ?? 0 };
}

// ---------- Anbindung an @discordjs/voice (im Bot: music.play(guild.id, query, () => connectVoice(channel))) ----------

export async function connectVoice(channel: VoiceBasedChannel): Promise<AudioSink> {
  const voice = await import("@discordjs/voice");
  const connection = voice.joinVoiceChannel({
    channelId: channel.id,
    guildId: channel.guild.id,
    // Der Adapter-Typ von discord.js und der von @discordjs/voice sind strukturell gleich, aber
    // getrennt deklariert; je nach Versionen passt die Zuweisung nicht. Der Umweg über unknown ist üblich.
    adapterCreator: channel.guild.voiceAdapterCreator as unknown as import("@discordjs/voice").DiscordGatewayAdapterCreator,
  });
  try {
    // Erst abspielen, wenn die Verbindung steht, sonst geht der Anfang verloren oder es bleibt still.
    await voice.entersState(connection, voice.VoiceConnectionStatus.Ready, 10_000);
  } catch (error) {
    connection.destroy(); // Zeitüberschreitung: halb offene Verbindung nicht liegen lassen
    throw error;
  }
  const player = voice.createAudioPlayer();
  connection.subscribe(player);
  player.on("error", (error) => console.error("[player]", error.message));
  return {
    // Arbitrary = "Format unbekannt": die Bibliothek schickt den Stream durch ffmpeg, statt ihn als
    // fertiges Opus zu behandeln. Bei einem rohen yt-dlp-Stream ist das nötig.
    play: (stream) => player.play(voice.createAudioResource(stream, { inputType: voice.StreamType.Arbitrary })),
    onIdle: (listener) => void player.on(voice.AudioPlayerStatus.Idle, listener),
    disconnect: () => connection.destroy(),
  };
}

// ---------- Demo: echte Kindprozesse (node statt yt-dlp), Attrappe statt Sprachkanal ----------

async function demo(): Promise<void> {
  const started: string[] = [];
  const children: ChildProcess[] = [];
  // "kurz…" endet von selbst nach 50 ms, alles andere läuft, bis es beendet wird.
  const fakeSource = (query: string): ChildProcess => {
    started.push(query);
    const ms = query.startsWith("kurz") ? 50 : 60_000;
    const child = spawn(process.execPath, ["-e", `process.stdout.write("audio"); setTimeout(() => {}, ${ms})`]);
    children.push(child);
    return child;
  };
  let connects = 0;
  let disconnects = 0;
  const fakeConnect = async (): Promise<AudioSink> => {
    connects++;
    let idle = () => {};
    return {
      play: (stream) => void stream.resume().once("close", () => idle()),
      onIdle: (listener) => void (idle = listener),
      disconnect: () => void disconnects++,
    };
  };
  const waitFor = async (condition: () => boolean) => {
    for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 25));
    assert.ok(condition(), "Zeitüberschreitung");
  };

  const music = createMusic(fakeSource);
  const results = await Promise.all([
    music.play("g1", "kurz-a", fakeConnect),
    music.play("g1", "lang-b", fakeConnect), // gleichzeitig: darf nicht ein zweites Mal beitreten
    music.play("g1", "lang-c", fakeConnect),
  ]);
  assert.deepEqual(results, ["playing", "queued", "queued"]);
  assert.equal(connects, 1);

  await waitFor(() => started.length === 2); // a endet von selbst → b
  assert.ok(music.skip("g1"));
  await waitFor(() => started.length === 3); // b abgebrochen → c
  assert.deepEqual(started, ["kurz-a", "lang-b", "lang-c"]);

  assert.ok(music.stop("g1"));
  await waitFor(() => children.every((child) => child.exitCode !== null || child.signalCode !== null));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(started.length, 3); // nach stop startet nichts mehr
  assert.equal(disconnects, 1);
  assert.equal(music.skip("g1"), false);

  // Queue läuft leer, Bot bleibt im Kanal: der nächste Titel muss sofort spielen.
  assert.equal(await music.play("g2", "kurz-d", fakeConnect), "playing");
  await waitFor(() => children[3].exitCode !== null);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await music.play("g2", "kurz-e", fakeConnect), "playing");
  assert.equal(connects, 2); // kein erneuter Beitritt
  music.stop("g2");

  // Programm fehlt (wie yt-dlp nicht installiert): kein Absturz, nächster Titel.
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(" "));
  const broken = createMusic((query) => (query === "fehlt" ? spawn("gibt-es-nicht-xyz", []) : fakeSource(query)));
  await broken.play("g3", "fehlt", fakeConnect);
  await broken.play("g3", "kurz-f", fakeConnect);
  await waitFor(() => started.includes("kurz-f"));
  console.error = originalError;
  assert.match(errors.join("\n"), /start failed/);
  broken.stop("g3");
  console.log("ok");
}

demo();
