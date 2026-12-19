/*
 * Stimme ohne Sprachaufnahmen: Sägezahn plus Atemrauschen durch drei Formant-Bandpässe (Vokal-Tabelle), ein Mund
 *
 * Wozu:      Figuren sollen ächzen, stöhnen, jammern, keuchen und seufzen, ohne Audiodateien und ohne dass es nach
 *            Piepton klingt. Die menschliche Stimme ist im Kern eine summende Quelle (Stimmbänder) durch Resonanzen
 *            (Mund, Rachen). Diese Resonanzen heißen Formanten; ihre ersten drei Frequenzen bestimmen den Vokal.
 * Ablauf:    1. Quelle: Sägezahn (obertonreich) mit Tonhöhen-Rampe f0 → f1 und leichtem Vibrato (LFO auf die
 *               Frequenz), gemischt mit Rauschen. `breath` 0 = nur Ton, 1 = nur Hauch (Flüstern, Keuchen).
 *            2. Drei Bandpässe parallel (Q ≈ 9) auf die Formanten des Vokals, leiser werdend (1, 0.6, 0.25),
 *               jede Frequenz um ±5 % gestreut, damit nicht jede Wiederholung gleich klingt.
 *            3. Hüllkurve: kurzer Anstieg, halten, exponentiell ausklingen; danach ein Tiefpass gegen Zischeln.
 *            4. Ein Mund: Rufe während eines laufenden Lauts werden verworfen (`busyUntil`), sonst redet die Figur
 *               über sich selbst. Atmen (`voice` direkt) darf das umgehen.
 *            5. Rezepte (Ächzen, Jammern, Stöhnen, Keuchen, Seufzen) sind nur Parameter-Sätze.
 * Herkunft:  eigenes Projekt (privat): src/games/fatty/fatty.ts (voice, speak und die Rezepte)
 * Braucht:   nichts (Browser mit WebAudio). Bausteine für Geräusche: Eintrag gamedev/audio/webaudio-synth-sounds.
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict formant-stimme-webaudio.ts
 *            und die erzeugte .js mit <script type="module" src="formant-stimme-webaudio.js"> in eine Seite einbinden.
 *            Knöpfe spielen die Rezepte hörbar; ?selftest rechnet in einen OfflineAudioContext.
 * Geprüft:   ja, am 2026-12-02 mit tsc und Playwright/Chromium headless (?selftest: Ausgabe nicht still, Vokal "a"
 *            hat mehr Energie um 700 bis 1200 Hz als "u", ein Mund verwirft den zweiten Ruf)
 */

// Formanten F1, F2, F3 in Hz (grobe Mittelwerte einer tiefen Stimme).
export const VOWELS = {
  u: [320, 800, 2400],
  o: [450, 850, 2500],
  a: [720, 1150, 2600],
  e: [500, 1700, 2500],
  i: [300, 2200, 2900],
} as const;
export type Vowel = keyof typeof VOWELS;

export interface Utterance {
  f0: number; // Tonhöhe am Anfang (Hz)
  f1: number; // am Ende
  len: number; // Sekunden
  vowel: Vowel;
  breath?: number; // 0..1
  vol?: number;
  at?: number; // Verzögerung in Sekunden
}

const FORMANT_GAIN = [1, 0.6, 0.25];

export class FormantVoice {
  private busyUntil = 0;
  private readonly noise: AudioBuffer;

  constructor(private readonly ctx: BaseAudioContext, private readonly out: AudioNode = ctx.destination, private readonly rnd: () => number = Math.random) {
    // Eine Sekunde weißes Rauschen, geloopt und mit zufälligem Startpunkt abgespielt.
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = this.rnd() * 2 - 1;
  }

  /** Spielt sofort, auch wenn der Mund belegt ist (für Atmen unter anderem). */
  voice({ f0, f1, len, vowel, breath = 0.25, vol = 0.5, at = 0 }: Utterance): void {
    const c = this.ctx, t = c.currentTime + at, stop = t + len + 0.05;
    const env = c.createGain(), lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3200;
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(vol, t + Math.min(0.04, len * 0.2));
    env.gain.setValueAtTime(vol, t + len * 0.55);
    env.gain.exponentialRampToValueAtTime(0.001, t + len); // nie auf 0: exponentiell wäre das ein Fehler
    env.connect(lp).connect(this.out);

    const src = c.createGain(); // Summe aus Ton und Hauch, geht an alle drei Formanten
    if (breath < 1) {
      const osc = c.createOscillator(), g = c.createGain(), wob = c.createOscillator(), wg = c.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f1, t + len);
      wob.frequency.value = 5 + this.rnd() * 2; // Vibrato 5 bis 7 Hz
      wg.gain.value = f0 * 0.03; // ±3 % der Tonhöhe
      wob.connect(wg).connect(osc.frequency);
      g.gain.value = 1 - breath;
      osc.connect(g).connect(src);
      osc.start(t); wob.start(t);
      osc.stop(stop); wob.stop(stop);
    }
    if (breath > 0) {
      const n = c.createBufferSource(), g = c.createGain();
      n.buffer = this.noise;
      n.loop = true;
      g.gain.value = breath * 1.6; // Rauschen verliert in den schmalen Bandpässen mehr als der Sägezahn
      n.connect(g).connect(src);
      n.start(t, this.rnd() * 0.3);
      n.stop(stop);
    }
    VOWELS[vowel].forEach((f, i) => {
      const bp = c.createBiquadFilter(), g = c.createGain();
      bp.type = 'bandpass';
      bp.frequency.value = f * (0.95 + this.rnd() * 0.1);
      bp.Q.value = 9;
      g.gain.value = FORMANT_GAIN[i]! * 4;
      src.connect(bp).connect(g).connect(env);
    });
  }

  /** Ein Mund: verworfen (false), solange der vorige Laut plus `gap` läuft. */
  speak(u: Utterance, gap = 0.05): boolean {
    if (this.ctx.currentTime < this.busyUntil) return false;
    this.busyUntil = this.ctx.currentTime + (u.at ?? 0) + u.len + gap;
    this.voice(u);
    return true;
  }
}

// Rezepte: nur Parameter. `strength` 0..1.
const pick = <T,>(a: readonly T[], rnd: () => number): T => a[Math.floor(rnd() * a.length)]!;
export const recipes = {
  grunt: (v: FormantVoice, strength = 0.5, rnd = Math.random) => {
    const f = 105 + rnd() * 20;
    return v.speak({ f0: f * (1 + strength * 0.15), f1: f * 0.7, len: 0.16 + strength * 0.08, vowel: pick(['u', 'o'] as const, rnd), breath: 0.35, vol: 0.35 + 0.2 * strength }, 0.12);
  },
  whine: (v: FormantVoice) => v.speak({ f0: 150, f1: 210, len: 0.45, vowel: 'e', breath: 0.15, vol: 0.4 }, 0.1),
  groan: (v: FormantVoice) => v.speak({ f0: 115, f1: 68, len: 1.3, vowel: 'o', breath: 0.3, vol: 0.55 }, 0.4),
  pant: (v: FormantVoice, out: boolean) => v.voice(out
    ? { f0: 110, f1: 95, len: 0.22, vowel: 'a', breath: 0.75, vol: 0.4 }
    : { f0: 100, f1: 105, len: 0.18, vowel: 'o', breath: 0.95, vol: 0.25 }),
  sigh: (v: FormantVoice) => {
    v.voice({ f0: 90, f1: 96, len: 0.7, vowel: 'e', breath: 0.97, vol: 0.2 }); // ein
    v.voice({ f0: 100, f1: 80, len: 0.8, vowel: 'a', breath: 0.8, vol: 0.22, at: 0.8 }); // aus
  },
};

// --- Demo und Selbsttest -------------------------------------------------------------------------------
function assert(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
  console.log(`ok: ${what}`);
}

/** Energie eines Frequenzbands per Goertzel über einige Stützfrequenzen (kein FFT nötig). */
function bandEnergy(x: Float32Array, rate: number, lo: number, hi: number): number {
  let e = 0;
  for (let f = lo; f <= hi; f += 25) {
    const w = (2 * Math.PI * f) / rate, k = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < x.length; i++) { const s = x[i]! + k * s1 - s2; s2 = s1; s1 = s; }
    e += s1 * s1 + s2 * s2 - k * s1 * s2;
  }
  return e / ((hi - lo) / 25 + 1);
}

async function selftest(): Promise<void> {
  const rate = 22050;
  const render = async (vowel: Vowel): Promise<Float32Array> => {
    const ctx = new OfflineAudioContext(1, rate, rate);
    let seed = 1;
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    new FormantVoice(ctx, ctx.destination, rnd).voice({ f0: 110, f1: 110, len: 0.8, vowel, breath: 0.2, vol: 0.5 });
    return (await ctx.startRendering()).getChannelData(0);
  };
  const a = await render('a'), u = await render('u');
  const peak = a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  console.log(`Spitze ${peak.toFixed(3)}`);
  assert(peak > 0.02 && peak <= 1, 'hörbar und nicht übersteuert');
  const ratio = (x: Float32Array): number => bandEnergy(x, rate, 700, 1200) / bandEnergy(x, rate, 250, 450);
  console.log(`Energie 700-1200 Hz / 250-450 Hz: a ${ratio(a).toFixed(2)}, u ${ratio(u).toFixed(2)}`);
  assert(ratio(a) > ratio(u) * 2, 'Vokal a ist heller als u (Formanten wirken)');

  const ctx = new OfflineAudioContext(1, rate, rate);
  const v = new FormantVoice(ctx);
  assert(recipes.groan(v) && !recipes.whine(v), 'ein Mund: der zweite Ruf wird verworfen');
}

if (typeof document !== 'undefined') {
  if (new URLSearchParams(location.search).has('selftest')) {
    selftest().then(() => console.log('SELFTEST OK'), (e) => { console.error(String(e)); console.log('SELFTEST FAILED'); });
  } else {
    let voice: FormantVoice | null = null;
    const get = (): FormantVoice => (voice ??= new FormantVoice(new AudioContext())); // erst nach einem Klick
    let out = true;
    for (const [label, play] of [
      ['Ächzen', () => recipes.grunt(get(), 0.8)], ['Jammern', () => recipes.whine(get())], ['Stöhnen', () => recipes.groan(get())],
      ['Keuchen', () => { recipes.pant(get(), out); out = !out; }], ['Seufzen', () => recipes.sigh(get())],
    ] as const) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = play;
      document.body.append(b, ' ');
    }
  }
}
