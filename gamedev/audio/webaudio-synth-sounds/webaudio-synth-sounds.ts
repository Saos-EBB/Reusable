/*
 * Alle Sounds synthetisch mit WebAudio (keine Dateien), mit Kompressor, Mindestabstand und 3D-Panning
 *
 * Wozu:      Ein Spiel braucht Einschläge, Klirren, Knistern und eine Geräuschkulisse, ohne Audiodateien zu laden.
 *            Drei Bausteine (Hüllkurve, Ton mit Frequenz-Rampe, gefiltertes Rauschen) reichen für fast alles.
 * Ablauf:    1. AudioContext erst beim ersten Sound anlegen (Browser erlauben Ton erst nach einer Nutzergeste).
 *            2. Kette: Sound -> master (Lautstärke) -> Kompressor -> Ausgang. Der Kompressor fängt viele gleichzeitige Treffer ab.
 *            3. `envelope` formt die Lautstärke, `tone` ist ein Oszillator mit fallender Frequenz, `noise` ist Rauschen durch ein Filter.
 *            4. Ein Rezept je Sound-Art setzt diese Bausteine zusammen.
 *            5. Ein Mindestabstand je Art verwirft Sounds, die zu dicht aufeinander folgen.
 *            6. Für Richtung: Sound in einen kurzlebigen HRTF-Panner schicken statt direkt in `master`.
 *            7. Geräuschkulisse: braunes Rauschen durch einen Tiefpass, dessen Grenzfrequenz ein langsamer LFO bewegt.
 * Herkunft:  AoeGrinder: src/fx/sound.ts; eigenes Projekt (privat): src/eigenes Projekt (privat)/horror-audio.ts
 * Braucht:   nichts (Browser mit WebAudio). Geprüft mit TypeScript 6 und Chromium (Playwright).
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict webaudio-synth-sounds.ts
 *            und die erzeugte .js mit <script type="module" src="webaudio-synth-sounds.js"> in eine Seite einbinden.
 *            Die Demo am Dateiende rechnet in einen OfflineAudioContext (kein Lautsprecher nötig); ein Klick spielt hörbar.
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless, Demo ohne Konsolenfehler
 */

type SoundKind = 'impact' | 'frost' | 'zap' | 'fire';
type Vec3 = { x: number; y: number; z: number };

// Mindestabstand in ms je Art. Ohne ihn stapeln sich z. B. 50 Treffer eines Kettenblitzes im selben Frame zu einem Knall.
const MIN_GAP_MS: Record<SoundKind, number> = { impact: 70, frost: 90, zap: 60, fire: 90 };
const VOLUME_KEY = 'demo.volume';
// exponentialRampToValueAtTime darf nie 0 als Ziel bekommen (wirft einen Fehler), deshalb "fast still".
const SILENT = 0.0001;

class Synth {
  readonly master: GainNode;
  private readonly noiseBuffer: AudioBuffer;

  // BaseAudioContext statt AudioContext: so läuft derselbe Code auch im OfflineAudioContext (Tests, Vorberechnung).
  constructor(readonly ctx: BaseAudioContext, volume: number) {
    this.master = ctx.createGain();
    this.master.gain.value = volume;
    const compressor = ctx.createDynamicsCompressor();   // viele Sounds zugleich dürfen nicht übersteuern
    this.master.connect(compressor).connect(ctx.destination);

    // Eine Sekunde weißes Rauschen, einmal erzeugt und von allen Rausch-Sounds geteilt.
    this.noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  // Hüllkurve: schnell auf `peak`, dann exponentiell ausklingen. Exponentiell klingt natürlicher als linear.
  private envelope(t: number, peak: number, attack: number, decay: number, dest: AudioNode): GainNode {
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(SILENT, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(SILENT * 2, peak), t + attack);
    gain.gain.exponentialRampToValueAtTime(SILENT, t + attack + decay);
    gain.connect(dest);
    return gain;
  }

  // Ton, dessen Frequenz von f0 nach f1 gleitet. Fallende Frequenz = "Wumms", fast gleiche = "Pling".
  tone(t: number, type: OscillatorType, f0: number, f1: number, peak: number, attack: number, decay: number, dest: AudioNode): void {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
    osc.connect(this.envelope(t, peak, attack, decay, dest));
    osc.start(t);
    osc.stop(t + attack + decay + 0.02);   // stop() räumt den Knoten auf, sonst läuft er für immer weiter
  }

  // Rauschen durch ein Filter: Tiefpass = dumpf, Hochpass = zischend, Bandpass mit hohem Q = Knistern.
  noise(t: number, filter: BiquadFilterType, f0: number, f1: number, q: number, peak: number, attack: number, decay: number, dest: AudioNode): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const biquad = this.ctx.createBiquadFilter();
    biquad.type = filter;
    biquad.Q.value = q;
    biquad.frequency.setValueAtTime(f0, t);
    biquad.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
    src.connect(biquad).connect(this.envelope(t, peak, attack, decay, dest));
    src.start(t, Math.random());           // zufälliger Einstieg, damit gleiche Sounds nicht identisch klingen
    src.stop(t + attack + decay + 0.02);
  }

  // Rezepte: jede Art ist nur eine Kombination der Bausteine. `k` skaliert die Lautstärke.
  play(kind: SoundKind, k = 1, dest: AudioNode = this.master): void {
    const t = this.ctx.currentTime;
    switch (kind) {
      case 'impact':
        this.tone(t, 'sine', 120, 36, 0.8 * k, 0.004, 0.26, dest);
        this.noise(t, 'lowpass', 2200, 180, 0.7, 0.42 * k, 0.002, 0.16, dest);
        break;
      case 'frost':   // Klirren: mehrere kurze, nicht zueinander passende hohe Töne, leicht versetzt
        for (let i = 0; i < 6; i++) {
          const at = t + i * 0.018 + Math.random() * 0.012, f = 2300 + Math.random() * 4200;
          this.tone(at, 'sine', f, f * 0.97, 0.12 * k, 0.001, 0.09 + Math.random() * 0.14, dest);
        }
        this.noise(t, 'highpass', 5200, 3200, 0.6, 0.14 * k, 0.002, 0.2, dest);
        break;
      case 'zap':     // Knistern: sehr kurze Rauschstöße in unregelmäßigem Abstand
        for (let i = 0; i < 5; i++) {
          const at = t + i * 0.015 + Math.random() * 0.008;
          this.noise(at, 'bandpass', 2600 + Math.random() * 3600, 1900, 3, 0.26 * k, 0.001, 0.016 + Math.random() * 0.02, dest);
        }
        break;
      case 'fire':
        this.tone(t, 'sine', 92, 40, 0.72 * k, 0.012, 0.4, dest);
        this.noise(t, 'lowpass', 1300, 120, 0.8, 0.5 * k, 0.015, 0.5, dest);
        break;
    }
  }

  // Sound an einem Ort im Raum. Ein eigener Panner pro Sound, der sich nach kurzer Zeit wieder abhängt.
  // HRTF rechnet die Richtung für Kopfhörer (auch "hinter dir"); 'equalpower' wäre billiger, kennt aber nur links/rechts.
  playAt(kind: SoundKind, at: Vec3, k = 1, model: PanningModelType = 'HRTF'): void {
    const panner = new PannerNode(this.ctx, { panningModel: model, distanceModel: 'inverse', refDistance: 1, rolloffFactor: 1 });
    panner.positionX.value = at.x; panner.positionY.value = at.y; panner.positionZ.value = at.z;
    panner.connect(this.master);
    this.play(kind, k, panner);
    if (this.ctx instanceof AudioContext) setTimeout(() => panner.disconnect(), 1500);   // sonst sammeln sich tote Panner
  }

  // Ohr des Spielers. Ältere Firefox-Versionen haben am Listener keine AudioParams, nur die alten Setter.
  setListener(pos: Vec3, forward: Vec3): void {
    const l = this.ctx.listener;
    if (l.positionX) {
      l.positionX.value = pos.x; l.positionY.value = pos.y; l.positionZ.value = pos.z;
      l.forwardX.value = forward.x; l.forwardY.value = forward.y; l.forwardZ.value = forward.z;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(forward.x, forward.y, forward.z, 0, 1, 0);
    }
  }

  // Geräuschkulisse: braunes Rauschen (jeder Wert hängt am vorigen, dadurch tief und weich) durch einen Tiefpass.
  // Ein LFO mit 0,07 Hz schiebt die Grenzfrequenz auf und ab: das "Atmen". Ein LFO ist nur ein sehr langsamer
  // Oszillator, dessen Ausgang nicht in den Lautsprecher geht, sondern in einen Parameter.
  startDrone(volume = 0.5): GainNode {
    const ctx = this.ctx;
    const brown = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const data = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; data[i] = last * 3.5; }
    const src = ctx.createBufferSource();
    src.buffer = brown;
    src.loop = true;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 220;
    const lfo = ctx.createOscillator(), lfoDepth = ctx.createGain();
    lfo.frequency.value = 0.07;
    lfoDepth.gain.value = 120;                  // Grenzfrequenz schwankt um +-120 Hz
    lfo.connect(lfoDepth).connect(lowpass.frequency);
    const drone = ctx.createGain();
    drone.gain.value = volume;
    src.connect(lowpass).connect(drone).connect(this.master);
    lfo.start();
    src.start();
    return drone;                               // zum späteren Ausblenden: drone.gain.linearRampToValueAtTime(...)
  }
}

// ---- Laufzeit-Hülle: ein Synth für die Seite, träge angelegt ------------------------------------------------------

function loadVolume(): number {
  try {
    const v = parseFloat(localStorage.getItem(VOLUME_KEY) ?? '');
    return v >= 0 && v <= 1 ? v : 0.6;          // NaN und Müll fallen durch den Vergleich auf den Standard
  } catch { return 0.6; }                       // localStorage kann gesperrt sein (privater Modus, iframe)
}

let live: Synth | null = null;
const lastPlayed: Partial<Record<SoundKind, number>> = {};

// Gibt true zurück, wenn der Sound gestartet wurde. Fehler werden geschluckt: fehlender Ton darf das Spiel nie anhalten.
export function playSound(kind: SoundKind, strength = 1, at?: Vec3): boolean {
  try {
    const now = performance.now();
    if (now - (lastPlayed[kind] ?? -1e9) < MIN_GAP_MS[kind]) return false;
    lastPlayed[kind] = now;
    live ??= new Synth(new AudioContext(), loadVolume());     // erst hier, nicht beim Laden der Seite
    const ctx = live.ctx as AudioContext;
    if (ctx.state === 'suspended') void ctx.resume();         // ohne Nutzergeste bleibt der Kontext angehalten
    if (at) live.playAt(kind, at, strength); else live.play(kind, strength);
    return true;
  } catch { return false; }
}

export function setVolume(v: number): void {
  if (live) live.master.gain.value = v;
  try { localStorage.setItem(VOLUME_KEY, String(v)); } catch { /* nicht speicherbar: gilt dann nur für diese Sitzung */ }
}

// ---- Demo ---------------------------------------------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }

function peak(data: Float32Array): number {
  let p = 0;
  for (const v of data) { assert(Number.isFinite(v), 'Sample ist endlich'); p = Math.max(p, Math.abs(v)); }
  return p;
}

async function demo(): Promise<void> {
  // 1. Offline rendern: 30 Einschläge im selben Moment. Ohne Kompressor wäre das 30-fach übersteuert.
  const rate = 44100;
  const off = new OfflineAudioContext(2, rate, rate);
  const synth = new Synth(off, 0.6);
  for (let i = 0; i < 30; i++) synth.play('impact');
  const loud = peak((await off.startRendering()).getChannelData(0));
  assert(loud > 0.05, 'es kommt Ton heraus');
  assert(loud < 6, 'Kompressor hält 30 gleichzeitige Treffer im Zaum (roh wären es etwa 15)');

  // 2. Richtung: Quelle rechts vom Hörer muss rechts lauter sein. 'equalpower', weil HRTF-Daten im Offline-Kontext
  //    erst nachgeladen werden; im Spiel ist HRTF der Standard von playAt.
  const off2 = new OfflineAudioContext(2, rate, rate);
  const synth2 = new Synth(off2, 0.6);
  synth2.setListener({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  synth2.playAt('fire', { x: 3, y: 0, z: 0 }, 1, 'equalpower');
  const buf = await off2.startRendering();
  assert(peak(buf.getChannelData(1)) > peak(buf.getChannelData(0)) * 2, 'rechts lauter als links');

  // 3. Drone erzeugt Dauerton.
  const off3 = new OfflineAudioContext(1, rate, rate);
  new Synth(off3, 0.6).startDrone();
  assert(peak((await off3.startRendering()).getChannelData(0)) > 0.01, 'Drone ist hörbar');

  // 4. Mindestabstand: zweiter gleicher Sound direkt danach wird verworfen, eine andere Art nicht.
  assert(playSound('zap') === true, 'erster Sound spielt');
  assert(playSound('zap') === false, 'zweiter im selben Moment wird verworfen');
  assert(playSound('frost') === true, 'andere Art hat ihren eigenen Abstand');

  // Hörprobe: jeder Klick ist eine Nutzergeste, ab dann läuft der echte Kontext.
  const kinds: SoundKind[] = ['impact', 'frost', 'zap', 'fire'];
  let n = 0;
  document.addEventListener('click', () => playSound(kinds[n++ % kinds.length]));
  console.log(`OK webaudio-synth-sounds (Spitze bei 30 Treffern: ${loud.toFixed(2)})`);
}

void demo();
