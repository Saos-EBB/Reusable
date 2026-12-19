/*
 * GLB-Modelle laden, klonen und Animations-Clips über eine Daten-Tabelle zuordnen
 *
 * Wozu:      Viele Figuren aus wenigen Modelldateien: jede Datei wird einmal geladen, jede Figur ist ein Klon mit
 *            eigenem Skelett und eigenem AnimationMixer. Modelle aus verschiedenen Quellen nennen ihre Clips
 *            unterschiedlich; eine Tabelle bildet die Namen des Spiels (Walk, Punch, Death …) auf die des Modells ab.
 * Ablauf:    1. Tabelle: je Figurentyp Datei, Zielhöhe, Clip-Zuordnung und was ohne Clip passiert.
 *            2. Datei laden und als Vorlage merken (Szene, Clips, gemessene Höhe). Das Promise wird gemerkt, nicht das
 *               Ergebnis: zwei gleichzeitige Anfragen lösen nur einen Ladevorgang aus.
 *            3. Vom Exporter verlorene Texturen nach Materialname nachladen.
 *            4. Figur erzeugen: SkeletonUtils.clone, auf Zielhöhe skalieren, Mixer und eine Action je Clip anlegen.
 *            5. play(name): Spielname -> Modellname, weich überblenden; einmalige Clips halten am Ende an.
 *            6. Fehlt der Clip, ersetzt Code die Bewegung (hüpfen, umkippen) und merkt trotzdem eine Dauer.
 *            7. Ausrüstung an einen Knochen hängen (Knochenname wie GLTFLoader ihn liefert).
 * Herkunft:  eigenes Projekt (privat): src/eigenes Projekt (privat)/horror-combat.ts (Loader, play, spawn, Waffe an Knochen), src/eigenes Projekt (privat)/horror-bestiary.ts
 *            (Tabelle), src/eigenes Projekt (privat)/horror-textures.ts (lose Texturen)
 * Braucht:   three 0.170 (npm i three @types/three), esbuild zum Bündeln. Geprüft mit TypeScript 6, Chromium (Playwright).
 *            Fremde Modelle haben Lizenzen: Quelle und Lizenz je Datei in einer NOTICE-Datei neben den Modellen festhalten.
 * Starten:   npx esbuild gltf-laden-clips-zuordnen.ts --bundle --format=esm --outfile=gltf-laden-clips-zuordnen.js
 *            dann in einer HTML-Seite: <script type="module" src="gltf-laden-clips-zuordnen.js"></script>
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict, esbuild-Bundle und Playwright/Chromium headless (SwiftShader).
 *            Die Demo baut ein kleines Modell mit Skelett und Clips, exportiert es im Browser als GLB und lädt es mit
 *            GLTFLoader zurück; es wird keine Modelldatei aus dem Netz geladen.
 */

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// ---------- Tabelle: Figurentypen als Daten ----------
// Die Namen, die der Spielcode benutzt. Mehr kennt er nicht.
type Clip = 'Walk' | 'Punch' | 'Death' | 'Idle';
type Fake = 'hop' | 'slide';

type CreatureSpec = {
  file: string;                                 // Dateiname ohne Endung
  height: number;                               // Zielhöhe in Metern; das Modell wird darauf skaliert
  clips: Partial<Record<Clip, string>>;         // Spielname -> Clipname im Modell. Fehlt einer, übernimmt `fake`.
  fake?: Fake;                                  // Ersatzbewegung für fehlende Clips
  looseTextures?: string[];                     // Materialnamen, deren Textur als eigene Datei daneben liegt
};

// Ein neues Monster ist eine Zeile hier, kein neuer Code.
const CREATURES = {
  walker: { file: 'm_walker', height: 1.8, clips: { Walk: 'zombie_forward', Punch: 'zombie_fight', Idle: 'zombie_idle' }, looseTextures: ['Skin Mat'] },
  blob: { file: 'm_walker', height: 0.6, clips: {}, fake: 'hop' },   // gleiche Datei, keine brauchbaren Clips: alles ersetzt
} satisfies Record<string, CreatureSpec>;
type CreatureId = keyof typeof CREATURES;

// ---------- Vorlagen: jede Datei einmal laden ----------
type Proto = { scene: THREE.Object3D; clips: THREE.AnimationClip[]; height: number };

// Woher Modell und Texturen kommen, ist austauschbar (Demo: aus dem Speicher). Normal:
//   loadModel:  file => new GLTFLoader().loadAsync(`/models/${file}.glb`)
//   textureUrl: (file, material) => `/models/${file}__${material}.jpg`
type Sources = { loadModel: (file: string) => Promise<GLTF>; textureUrl: (file: string, material: string) => string };

// Dateinamen-tauglicher Materialname: alles außer [A-Za-z0-9_.-] wird "_". Dieselbe Regel muss das Skript benutzen,
// das die Texturen beim Export neben das Modell schreibt.
const safeName = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '_');

class ModelLibrary {
  private readonly protos = new Map<string, Promise<Proto>>();
  private readonly textureLoader = new THREE.TextureLoader();
  private sources: Sources;
  loads = 0;                                    // nur für die Prüfung
  constructor(sources: Sources) { this.sources = sources; }

  proto(spec: CreatureSpec): Promise<Proto> {
    let p = this.protos.get(spec.file);
    if (!p) {
      p = this.load(spec);
      this.protos.set(spec.file, p);            // das Promise merken: wer währenddessen fragt, wartet auf denselben Ladevorgang
    }
    return p;
  }

  private async load(spec: CreatureSpec): Promise<Proto> {
    this.loads++;
    const gltf = await this.sources.loadModel(spec.file);
    await this.applyLooseTextures(gltf.scene, spec);
    // Höhe einmal an der Vorlage messen. Bei SkinnedMesh VOR dem ersten Mixer-Update messen (Ruhepose).
    const box = new THREE.Box3().setFromObject(gltf.scene);
    return { scene: gltf.scene, clips: gltf.animations, height: box.max.y - box.min.y };
  }

  // Manche Exporter verlieren Texturen (nicht unterstütztes Material-Setup). Die liegen dann als
  // <datei>__<material>.jpg neben dem Modell und werden hier über den Materialnamen wieder angehängt.
  private async applyLooseTextures(root: THREE.Object3D, spec: CreatureSpec) {
    if (!spec.looseTextures) return;
    const maps = new Map<string, THREE.Texture | null>();
    await Promise.all(spec.looseTextures.map(async name => {
      // Fehlende Datei ist kein Abbruchgrund: die Figur erscheint dann eben einfarbig.
      const tex = await this.textureLoader.loadAsync(this.sources.textureUrl(spec.file, safeName(name))).catch(() => null);
      if (tex) {
        tex.colorSpace = THREE.SRGBColorSpace;  // Farbtexturen sind sRGB; ohne die Angabe wirken sie ausgewaschen
        tex.flipY = false;                      // glTF-UVs haben den Ursprung oben links, TextureLoader dreht sonst um
      }
      maps.set(safeName(name), tex);
    }));
    root.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const mat of (Array.isArray(o.material) ? o.material : [o.material]) as THREE.MeshStandardMaterial[]) {
        const tex = maps.get(safeName(mat.name));
        if (tex) { mat.map = tex; mat.color.set(0xffffff); mat.needsUpdate = true; }
      }
    });
  }
}

// ---------- Eine Figur im Spiel ----------
class Creature {
  readonly root: THREE.Object3D;
  readonly height: number;
  readonly mixer: THREE.AnimationMixer;
  readonly actions: Record<string, THREE.AnimationAction>;
  current = '';
  busy = 0;                                     // Sekunden, die eine einmalige Bewegung (Schlag, Tod) noch läuft
  private fakeT = 0;
  private spec: CreatureSpec;

  constructor(spec: CreatureSpec, proto: Proto) {
    this.spec = spec;
    // SkeletonUtils.clone, NICHT proto.scene.clone(): das normale clone kopiert die Meshes, lässt sie aber am Skelett
    // der Vorlage hängen. Alle Klone würden sich dann gemeinsam bewegen oder gar nicht.
    // Geometrie und Material bleiben geteilt (gewollt: wenig Speicher). Wer eine Figur einfärbt, klont vorher ihr Material.
    this.root = SkeletonUtils.clone(proto.scene);
    this.root.scale.multiplyScalar(spec.height / proto.height);
    this.height = spec.height;
    // Ein Mixer je Figur: er hält die Abspielzeit. Die Clips selbst (Keyframes) teilen sich alle Figuren.
    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = Object.fromEntries(proto.clips.map(c => [c.name, this.mixer.clipAction(c)]));
  }

  private action(name: string): THREE.AnimationAction | undefined {
    const real = this.spec.clips[name as Clip];
    return real ? this.actions[real] : undefined;
  }

  // once = true: einmal abspielen und in der Endpose stehen bleiben (Schlag, Tod). Sonst Schleife.
  play(name: Clip, once = false) {
    if (this.current === name && !once) return;       // läuft schon: nicht neu starten, sonst ruckt die Schleife
    const next = this.action(name);
    this.action(this.current)?.fadeOut(0.15);         // weich ausblenden statt stop(): kein Sprung zwischen den Posen
    this.current = name;
    this.fakeT = 0;
    if (!next) {
      // Kein Clip im Modell: der Code ersetzt die Bewegung in update(). Die Dauer trotzdem setzen,
      // sonst wäre z. B. ein Schlag ohne Clip sofort vorbei und die Figur schlüge in jedem Frame.
      if (once) this.busy = name === 'Death' ? 0.6 : 0.5;
      return;
    }
    // reset() vor play(): eine früher ausgeblendete Action hat Gewicht 0 und steht am Ende.
    next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity).fadeIn(0.15).play();
    next.clampWhenFinished = once;                    // ohne das springt die Figur nach dem Clip in die Ruhepose zurück
    if (once) this.busy = next.getClip().duration / next.timeScale;
  }

  update(dt: number) {
    this.mixer.update(dt);
    this.busy = Math.max(0, this.busy - dt);
    this.fakeT += dt;
    if (this.action(this.current)) return;
    // Ersatzbewegungen für Modelle ohne passenden Clip.
    if (this.current === 'Death') this.root.rotation.x = -Math.min(1, this.fakeT / 0.6) * Math.PI / 2;        // umkippen
    else if (this.current === 'Walk' && this.spec.fake === 'hop') this.root.position.y = Math.abs(Math.sin(this.fakeT * 8)) * 0.25 * this.height;
    else if (this.current === 'Punch') this.root.position.y = Math.sin(Math.min(1, this.fakeT / 0.5) * Math.PI) * 0.15 * this.height;   // Satz nach vorn/oben
  }

  // Ausrüstung in die Hand: als Kind des Knochens folgt sie jeder Animation von selbst.
  // GLTFLoader säubert Knotennamen für das Animationssystem: aus "Hand.L" im Modell wird "HandL".
  // PropertyBinding.sanitizeNodeName ist genau diese Regel; damit sucht man mit dem Namen aus dem 3D-Programm.
  attach(boneName: string, item: THREE.Object3D): boolean {
    const bone = this.root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(boneName));
    if (!bone) return false;
    bone.add(item);
    return true;
  }
}

async function spawn(lib: ModelLibrary, id: CreatureId, scene: THREE.Scene, at: THREE.Vector3): Promise<Creature> {
  const spec: CreatureSpec = CREATURES[id];
  const creature = new Creature(spec, await lib.proto(spec));
  creature.root.position.copy(at);
  creature.play('Idle');
  // Zufälliger Startversatz: sonst laufen alle Figuren desselben Typs im Gleichschritt.
  creature.mixer.update(Math.random());
  scene.add(creature.root);
  return creature;
}

// ---------------------------------------------------------------- Demo
function assert(ok: boolean, msg: string) { if (!ok) throw new Error('Assertion: ' + msg); }

// Baut ein Mini-Modell (Zylinder mit zwei Knochen, drei Clips) und exportiert es als GLB in den Speicher.
async function buildDemoGlb(): Promise<ArrayBuffer> {
  const geo = new THREE.CylinderGeometry(0.2, 0.2, 2, 8, 4);
  geo.translate(0, 1, 0);
  const pos = geo.attributes.position;
  const skinIndex: number[] = [], skinWeight: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const upper = pos.getY(i) / 2;              // 0 unten, 1 oben: oben folgt dem zweiten Knochen
    skinIndex.push(0, 1, 0, 0);
    skinWeight.push(1 - upper, upper, 0, 0);
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const material = new THREE.MeshStandardMaterial({ color: 0x7a9a6a });
  material.name = 'Skin Mat';
  const mesh = new THREE.SkinnedMesh(geo, material);
  const rootBone = new THREE.Bone(), hand = new THREE.Bone();
  rootBone.name = 'Root';
  hand.name = 'Hand.L';                         // Name mit Punkt, wie ihn Blender für linke/rechte Knochen vergibt
  hand.position.y = 1;
  rootBone.add(hand);
  mesh.add(rootBone);
  mesh.bind(new THREE.Skeleton([rootBone, hand]));
  const model = new THREE.Group();
  model.add(mesh);

  const q = (angle: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle).toArray();
  // Spuren über die uuid des Knochens ansprechen: der Name enthält einen Punkt, und der Punkt trennt im
  // Spurnamen Knoten und Eigenschaft.
  const sway = (name: string, angle: number, duration: number) =>
    new THREE.AnimationClip(name, duration, [new THREE.QuaternionKeyframeTrack(`${hand.uuid}.quaternion`, [0, duration / 2, duration], [...q(-angle), ...q(angle), ...q(-angle)])]);
  const clips = [sway('zombie_idle', 0.05, 2), sway('zombie_forward', 0.4, 1), sway('zombie_fight', 1.2, 0.4)];
  return await new GLTFExporter().parseAsync(model, { binary: true, animations: clips }) as ArrayBuffer;
}

async function demo() {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1c2026);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 50);
  camera.position.set(0, 1.5, 6);

  const glb = await buildDemoGlb();
  // 2x2-Pixel-Textur als data-URL statt einer Datei neben dem Modell.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2;
  canvas.getContext('2d')!.fillRect(0, 0, 1, 1);
  const lib = new ModelLibrary({
    loadModel: () => new GLTFLoader().parseAsync(glb, ''),
    textureUrl: () => canvas.toDataURL(),
  });

  // Drei Figuren aus einer Datei, zwei davon gleichzeitig angefragt: trotzdem nur ein Ladevorgang.
  const [a, b] = await Promise.all([spawn(lib, 'walker', scene, new THREE.Vector3(-1.5, 0, 0)), spawn(lib, 'walker', scene, new THREE.Vector3(0, 0, 0))]);
  const blob = await spawn(lib, 'blob', scene, new THREE.Vector3(1.5, 0, 0));
  assert(lib.loads === 1, 'Datei nur einmal geladen');

  // Zielhöhe aus der Tabelle: Vorlage ist 2 m hoch, walker 1.8 m, blob 0.6 m.
  assert(Math.abs(a.root.scale.y - 0.9) < 1e-3 && Math.abs(blob.root.scale.y - 0.3) < 1e-3, 'auf Zielhöhe skaliert');

  // Eigene Skelette: a läuft, b steht. Der Handknochen von a dreht sich weit, der von b kaum.
  const handOf = (c: Creature) => c.root.getObjectByName('HandL')!;
  assert(!!handOf(a) && !a.root.getObjectByName('Hand.L'), 'GLTFLoader hat den Punkt aus dem Knochennamen entfernt');
  assert(handOf(a) !== handOf(b), 'jeder Klon hat eigene Knochen');
  a.play('Walk');
  for (let i = 0; i < 30; i++) { a.update(0.05); b.update(0.05); }
  const angle = (c: Creature) => 2 * Math.acos(Math.min(1, Math.abs(handOf(c).quaternion.w)));
  assert(angle(a) > 0.2 && angle(b) < 0.1, `a bewegt sich (${angle(a).toFixed(2)}), b nicht (${angle(b).toFixed(2)})`);
  assert(a.actions.zombie_forward.isRunning() && a.current === 'Walk', 'Spielname Walk spielt den Clip zombie_forward');

  // Einmaliger Clip: busy = Clipdauer; danach hält die Endpose.
  a.play('Punch', true);
  assert(Math.abs(a.busy - 0.4) < 1e-6, 'busy ist die Dauer des Schlag-Clips');
  for (let i = 0; i < 12; i++) a.update(0.05);
  assert(a.busy === 0 && a.actions.zombie_fight.paused, 'Schlag ist fertig und hält an');

  // Fehlender Clip: blob hat kein Walk und hüpft stattdessen; Tod ohne Clip kippt um und dauert trotzdem.
  blob.play('Walk');
  blob.update(0.1);
  assert(blob.root.position.y > 0, 'Ersatzbewegung hüpfen');
  blob.play('Death', true);
  assert(blob.busy === 0.6, 'Tod ohne Clip hat eine Dauer');
  for (let i = 0; i < 20; i++) blob.update(0.05);
  assert(Math.abs(blob.root.rotation.x + Math.PI / 2) < 1e-6, 'umgekippt');

  // Ausrüstung an den Knochen, mit dem Namen aus dem 3D-Programm.
  const sword = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.8, 0.05), new THREE.MeshStandardMaterial({ color: 0xd0d0e0 }));
  assert(a.attach('Hand.L', sword) && sword.parent === handOf(a), 'Schwert hängt am Handknochen');
  assert(!a.attach('Tail', sword.clone()), 'unbekannter Knochen wird gemeldet');

  // Lose Textur wurde über den Materialnamen ("Skin Mat" -> "Skin_Mat") zugeordnet.
  let textured = 0;
  a.root.traverse(o => { if (o instanceof THREE.Mesh && (o.material as THREE.MeshStandardMaterial).map) textured++; });
  assert(textured === 1, 'Textur nachgeladen');

  renderer.render(scene, camera);
  console.log(`demo ok: 3 Figuren aus 1 Ladevorgang, Clips ${Object.keys(a.actions).join(', ')}`);
}

demo();
