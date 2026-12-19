/*
3D-Drahtgitter auf 2D-Canvas: Rotation, Perspektiv-Division, Kantenliste, Tiefen-Shading

Wozu:      Ein 3D-Modell als Drahtgitter zeigen, ohne WebGL und ohne Bibliothek. Die ganze "3D-Engine"
           ist: Punkte drehen, durch z teilen, Linien ziehen. Mit ein paar Kniffen bleibt das auch bei
           zehntausenden Kanten flüssig.
Ablauf:    1. Modell als typisierte Arrays: Punkte (x, y, z hintereinander) und Flächen (Indexlisten).
           2. Aus den Flächen eine Liste eindeutiger Kanten bauen; dabei fällt der Schnitt (Cutaway).
           3. Drehen: die Punkte selbst werden in einer Achsenebene weitergedreht.
           4. Pro Frame jeden Punkt EINMAL projizieren: z verschieben, x/z und y/z, auf Pixel abbilden.
           5. Kanten nach mittlerer Tiefe in 16 Töpfe sortieren.
           6. Töpfe von fern nach nah zeichnen, je ein Pfad und ein `stroke`.
           7. Nur zeichnen, wenn sich etwas geändert hat.
Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/renderer.js (gelesen).
           Weitere Fassungen laut Inventur, für dieses Beispiel nicht gegengelesen: eigenes Projekt (privat): js/modules/wireframe.js;
           eigenes Projekt (privat): src/projects/widgets/renderer.ts; eigenes Projekt (privat): src/slides/skull.ts;
           eigenes Projekt (privat)/frontend/b2b-cv: lib/portfolio/Renderer.tsx
Braucht:   nichts (Browser mit Canvas 2D); drahtgitter-3d-auf-2d-canvas.html im selben Ordner
Starten:   npx tsc --target es2022 --module es2022 drahtgitter-3d-auf-2d-canvas.ts   (erzeugt die .js)
           dann drahtgitter-3d-auf-2d-canvas.html im Browser öffnen.
Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless) über die HTML-Datei: Kanten eindeutig
           (halb so viele wie Flächenkanten), Ziehen dreht und zeichnet neu, ohne Eingabe kein neuer Frame, Schnitt
           verringert die Kantenzahl; keine Konsolenfehler
*/

// Kein import/export: tsc erzeugt ein klassisches Skript, das auch von file:// lädt.
(() => {
  type Axis = 0 | 1 | 2; // x, y, z

  interface Model {
    vertices: Float64Array; // x0, y0, z0, x1, y1, z1, …
    faces: Uint32Array[]; // je Fläche die Punktindizes (Dreiecke und Vierecke gemischt möglich)
  }

  // ------------------------------------------------------------ Beispielmodell: Torus aus Vierecken
  function makeTorus(rings: number, sides: number, R = 0.7, r = 0.3): Model {
    const vertices = new Float64Array(rings * sides * 3);
    const faces: Uint32Array[] = [];
    for (let i = 0; i < rings; i++) {
      const u = (i / rings) * Math.PI * 2;
      for (let j = 0; j < sides; j++) {
        const v = (j / sides) * Math.PI * 2;
        const k = (i * sides + j) * 3;
        vertices[k] = (R + r * Math.cos(v)) * Math.cos(u);
        vertices[k + 1] = r * Math.sin(v);
        vertices[k + 2] = (R + r * Math.cos(v)) * Math.sin(u);
        const i2 = (i + 1) % rings, j2 = (j + 1) % sides;
        faces.push(Uint32Array.of(i * sides + j, i2 * sides + j, i2 * sides + j2, i * sides + j2));
      }
    }
    return { vertices, faces };
  }

  // ------------------------------------------------------------ Drehen in einer Achsenebene
  // Dreht alle Punkte um `angle` in der Ebene der Achsen a und b. [0, 2] (x, z) ist die Drehung um
  // die y-Achse. Die Reihenfolge im Paar bestimmt den Drehsinn: [2, 0] dreht andersherum.
  // Die Punkte werden an Ort und Stelle überschrieben: kein neues Array, nichts für den GC.
  function rotate(vertices: Float64Array, angle: number, a: Axis, b: Axis): void {
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let k = 0; k < vertices.length; k += 3) {
      const va = vertices[k + a], vb = vertices[k + b];
      vertices[k + a] = va * c - vb * s;
      vertices[k + b] = va * s + vb * c;
    }
  }

  // ------------------------------------------------------------ eindeutige Kanten, mit Schnitt
  // Benachbarte Flächen teilen sich jede Kante. Ohne Deduplizieren würde jede Kante doppelt
  // gezeichnet: doppelte Arbeit, und doppelt gezeichnete Linien wirken heller.
  // Der Schnitt wird hier entschieden, nicht in der Zeichenschleife: dort gibt es nur noch Kanten,
  // keine Flächen mehr. Er kostet so auch nichts pro Frame, nur wenn die Ebene verschoben wird.
  // `raw` sind die UNGEDREHTEN Punkte: die Schnittebene dreht dadurch mit dem Modell mit.
  function buildEdges(model: Model, raw: Float64Array, cutAxis: Axis, cut: number): Uint32Array {
    const seen = new Set<number>();
    const edges: number[] = [];
    const n = raw.length / 3;
    for (const face of model.faces) {
      // Schwerpunkt über face.length mitteln, nicht über 3: Vierecke kommen auch vor.
      let center = 0;
      for (const i of face) center += raw[i * 3 + cutAxis];
      if (center / face.length > cut) continue; // Fläche ganz weg; grob, aber gut zum Hineinsehen
      for (let i = 0; i < face.length; i++) {
        const a = face[i], b = face[(i + 1) % face.length];
        // Schlüssel unabhängig von der Richtung: (a,b) und (b,a) sind dieselbe Kante.
        const key = a < b ? a * n + b : b * n + a;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push(a, b);
      }
    }
    return Uint32Array.from(edges);
  }

  // Größter Wert auf einer Achse: Startwert, bei dem nichts abgeschnitten ist. Aus dem Modell
  // ablesen statt fest eintragen, weil jedes Modell die Achsen anders weit ausfüllt.
  function maxOnAxis(raw: Float64Array, axis: Axis): number {
    let max = -Infinity;
    for (let k = axis; k < raw.length; k += 3) if (raw[k] > max) max = raw[k];
    return max;
  }

  // ------------------------------------------------------------ Renderer
  const SHADES = 16;

  function createRenderer(canvas: HTMLCanvasElement, model: Model) {
    const ctx = canvas.getContext("2d")!;
    const raw = model.vertices.slice(); // unverändert, für den Schnitt
    const mesh = model.vertices.slice(); // wird gedreht
    const count = mesh.length / 3;
    // Arbeitsspeicher einmal anlegen. In frame() entsteht kein einziges Objekt.
    const sx = new Float32Array(count), sy = new Float32Array(count), sz = new Float32Array(count);
    let distance = 2.6; // Abstand der Kamera: wird vor dem Teilen auf z addiert
    const cutAxis: Axis = 2;
    let cut = maxOnAxis(raw, cutAxis) + 0.01;
    let edges = buildEdges(model, raw, cutAxis, cut);
    let bucketOf = new Uint8Array(edges.length / 2);
    let palette: string[] = [];
    let dirty = true;
    let frames = 0;

    // Farbrampe einmal vorab berechnen (nah hell, fern dunkel), nicht pro Kante mischen.
    // Die Grundfarbe kommt aus einem CSS-Token; nach einem Theme-Wechsel erneut aufrufen.
    function readColors(): void {
      const hue = getComputedStyle(canvas).getPropertyValue("--wire-hue").trim() || "210";
      // Oben bei 75 % deckeln: hellere Stufen lesen als Weiß, und wo viele nahe Kanten
      // übereinanderliegen, wird daraus ein weißer Fleck.
      palette = Array.from({ length: SHADES }, (_, i) => `hsl(${hue} 85% ${75 - i * 4}%)`);
      dirty = true;
    }

    function frame(): void {
      if (!dirty) return;
      dirty = false;
      frames++;
      const w = canvas.width, h = canvas.height;
      const scale = Math.min(w, h) / 2;

      // Eine Projektion pro Punkt, nicht pro Kantenende: jeder Punkt gehört im Schnitt zu vier
      // Kanten. Nebenbei die z-Spanne des Modells messen.
      let near = Infinity, far = -Infinity;
      for (let i = 0, k = 0; i < count; i++, k += 3) {
        const z = mesh[k + 2] + distance;
        sz[i] = z;
        // DIE Formel: Perspektive ist Teilen durch die Tiefe. Was doppelt so weit weg ist,
        // erscheint halb so groß.
        sx[i] = w / 2 + (mesh[k] / z) * scale;
        sy[i] = h / 2 - (mesh[k + 1] / z) * scale; // y umdrehen: Canvas zählt nach unten
        if (z < near) near = z;
        if (z > far) far = z;
      }
      // Tiefenfenster aus der echten Spanne. Ein fest geratener Bereich ist immer zu breit, dann
      // landen fast alle Kanten in zwei, drei mittleren Farben.
      const span = far > near ? far - near : 1;

      for (let e = 0; e < bucketOf.length; e++) {
        const a = edges[e * 2], b = edges[e * 2 + 1];
        // Hinter (oder in) der Kamera: die Division würde die Kante gespiegelt und riesig ins
        // Bild werfen. 255 = nicht zeichnen.
        if (sz[a] <= 0.01 || sz[b] <= 0.01) { bucketOf[e] = 255; continue; }
        const t = ((sz[a] + sz[b]) / 2 - near) / span;
        bucketOf[e] = Math.min(SHADES - 1, Math.max(0, Math.floor(t * SHADES)));
      }

      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 1;
      // Fern zuerst, damit nahe (helle) Kanten obenauf liegen. Ein Pfad pro Topf: 16 stroke()
      // statt eines pro Kante, das ist der größte einzelne Gewinn.
      for (let s = SHADES - 1; s >= 0; s--) {
        ctx.strokeStyle = palette[s];
        ctx.beginPath();
        for (let e = 0; e < bucketOf.length; e++) {
          if (bucketOf[e] !== s) continue;
          const a = edges[e * 2], b = edges[e * 2 + 1];
          ctx.moveTo(sx[a], sy[a]);
          ctx.lineTo(sx[b], sy[b]);
        }
        ctx.stroke();
      }
    }

    readColors();
    return {
      frame,
      readColors,
      // Um die Bildschirmachsen drehen: waagrecht ziehen dreht in der x-z-Ebene, senkrecht in y-z.
      // Weil die Punkte selbst weitergedreht werden, gibt es keinen Winkel, der sich aufsummiert
      // oder beim Wechsel der Achse springt.
      rotateBy(dx: number, dy: number) { rotate(mesh, dx, 0, 2); rotate(mesh, dy, 1, 2); dirty = true; },
      // Multiplikativ zoomen: ein fester Schritt wäre aus der Ferne unsichtbar und aus der Nähe ein Sprung.
      // Nie bis 0: dann stünde die Kamera im Modell und alles läge hinter ihr.
      zoomBy(factor: number) { distance = Math.max(0.3, distance * factor); dirty = true; },
      setCut(fraction: number) { // 1 = nichts weg, 0 = alles weg
        const max = maxOnAxis(raw, cutAxis);
        cut = -max + fraction * 2 * max + 0.01;
        edges = buildEdges(model, raw, cutAxis, cut);
        bucketOf = new Uint8Array(edges.length / 2);
        dirty = true;
      },
      get edgeCount() { return edges.length / 2; },
      get frames() { return frames; },
    };
  }

  // ------------------------------------------------------------ Verdrahtung mit der Seite
  const canvas = document.getElementById("wire") as HTMLCanvasElement;
  const model = makeTorus(48, 24);
  const renderer = createRenderer(canvas, model);
  renderer.rotateBy(0.6, 0.5);

  let auto = false;
  let dragging = false;
  let lastX = 0, lastY = 0;
  canvas.addEventListener("pointerdown", (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId); // Ziehen läuft weiter, auch wenn der Zeiger die Canvas verlässt
  });
  canvas.addEventListener("pointerup", () => { dragging = false; });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    renderer.rotateBy((e.clientX - lastX) * 0.01, (lastY - e.clientY) * 0.01);
    lastX = e.clientX;
    lastY = e.clientY;
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    renderer.zoomBy(e.deltaY < 0 ? 1 / 1.1 : 1.1);
  }, { passive: false }); // sonst wirkt preventDefault nicht und die Seite scrollt mit
  document.getElementById("auto")?.addEventListener("click", () => { auto = !auto; });
  document.getElementById("cut")?.addEventListener("input", (e) => {
    renderer.setCut(Number((e.target as HTMLInputElement).value) / 100);
  });
  // Theme-Wechsel: Farben neu aus dem CSS lesen.
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => renderer.readColors());

  function loop(): void {
    if (auto) renderer.rotateBy(0.01, 0.004);
    renderer.frame(); // zeichnet nur, wenn etwas "dirty" gesetzt hat
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  const faceEdges = model.faces.reduce((sum, f) => sum + f.length, 0);
  console.assert(renderer.edgeCount === faceEdges / 2, "geschlossenes Netz: jede Kante gehört zu genau zwei Flächen");
  Object.assign(window, { wire: renderer, wireFaceEdges: faceEdges });
})();
