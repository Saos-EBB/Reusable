/*
Maus-/Rad-Eingaben aufsummieren und nur einmal pro Frame anwenden

Wozu:      `mousemove` und `wheel` feuern öfter, als der Bildschirm Bilder zeigt (Gaming-Mäuse bis
           1000-mal pro Sekunde). Hängt teure Arbeit direkt am Event (100 000 Punkte drehen, eine
           Kantenliste neu bauen), rechnet der Browser Ergebnisse aus, die nie jemand sieht, und ruckelt.
           Lösung: die Handler merken sich nur, WIE VIEL sich geändert hat; gerechnet wird einmal pro Frame.
Ablauf:    1. Handler addieren Drehwinkel, Zoomfaktor und Schnitt-Schritte in ein `pending`-Objekt.
           2. Der rAF-Loop prüft pro Frame, ob etwas aufgelaufen ist.
           3. Wenn ja: einmal anwenden, `pending` zurücksetzen, neu zeichnen. Wenn nein: nichts tun.
           Dazu die Browser-Eigenheiten für Ziehen, Zoom, rechte Taste und Daumentasten (siehe Kommentare).
Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/renderer.js (Abschnitt Maussteuerung und frame())
Braucht:   nichts (Browser)
Starten:   Eine HTML-Datei daneben legen mit: <script src="eingaben-sammeln-einmal-pro-frame.js"></script>
           (am Ende von <body>) und im Browser öffnen. Die Demo baut ihre Canvas selbst.
           Links ziehen dreht, Mausrad zoomt, rechte Taste halten + Mausrad verschiebt den Schnitt,
           Daumentaste oder Taste "a" wechselt die Achse.
Geprüft:   ja, am 2026-11-15 mit Playwright (Chromium headless): 200 mousemove-Events in einem Frame führen zu
           genau einer Anwendung mit der Summe der Winkel; Rad, rechte Taste + Rad und Achsenwechsel wirken;
           ohne Eingabe wird nicht gerechnet; keine Konsolenfehler

Gegenüber dem Original geändert: `requestAnimationFrame` statt `setTimeout(frame, 1000 / 30)`.
setTimeout läuft nicht im Takt des Bildschirms (Bilder werden doppelt oder gar nicht gezeigt),
driftet unter Last und läuft im Hintergrund-Tab weiter.
*/
"use strict";

(() => {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 400;
  canvas.style.cssText = "display:block;margin:2rem auto;background:#05070b;cursor:grab";
  document.body.append(canvas);
  const ctx = canvas.getContext("2d");

  // ------------------------------------------------------------ die "teure" Arbeit
  // 100 000 Punkte als ein Float32Array. Sie zu drehen dauert etwa eine Millisekunde: pro Frame
  // kein Problem, pro Event (bei 1000 Events pro Sekunde) frisst es die ganze Rechenzeit.
  const COUNT = 100_000;
  const points = new Float32Array(COUNT * 3);
  for (let i = 0; i < points.length; i++) points[i] = Math.random() * 2 - 1;

  function rotatePoints(angle, a, b) {
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let k = 0; k < points.length; k += 3) {
      const va = points[k + a], vb = points[k + b];
      points[k + a] = va * c - vb * s;
      points[k + b] = va * s + vb * c;
    }
  }

  // ------------------------------------------------------------ Zustand
  const AXES = ["x", "y", "z"];
  const CUT_STEP = 0.05;
  const ZOOM_STEP = 1.1;
  const MIN_DISTANCE = 0.3; // nie bis 0: geteilt wird durch den Abstand
  const state = { distance: 3, cut: 1, axis: 2, rotatedTotal: 0 };

  // Alles, was seit dem letzten Frame an Eingaben aufgelaufen ist. Nur Zahlen, keine Events:
  // Event-Objekte aufzubewahren hieße, sie später einzeln abzuarbeiten, und genau das soll wegfallen.
  const pending = { rotX: 0, rotY: 0, zoom: 1, cutSteps: 0, axisSteps: 0 };
  const stats = { events: 0, applies: 0, frames: 0 }; // für die Anzeige und die Prüfung

  // ------------------------------------------------------------ Handler: nur aufsummieren
  let dragging = false;
  let lastX = 0, lastY = 0;

  canvas.addEventListener("mousedown", (e) => {
    // Daumentaste "zurück" ist in der DOM-Zählung button 3 (0 links, 1 Rad, 2 rechts, 3 zurück,
    // 4 vor). Auf der Maus steht oft "4", weil sie ab 1 zählt.
    if (e.button === 3) {
      e.preventDefault(); // sonst geht der Browser eine Seite zurück
      pending.axisSteps++;
      return;
    }
    if (e.button !== 0) return; // nur links dreht; rechts gehört dem Schnitt
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    e.preventDefault(); // verhindert, dass das Ziehen Text auf der Seite markiert
  });

  // Manche Browser hängen "zurück/vor" nicht an mousedown, sondern an auxclick. Beides abfangen.
  canvas.addEventListener("auxclick", (e) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  });

  // Ohne das öffnet die rechte Taste das Kontextmenü (unter Linux schon beim Drücken).
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // mousemove und mouseup auf window, NICHT auf der Canvas: sonst bleibt das Ziehen hängen, sobald
  // der Zeiger die Canvas verlässt, und ein Loslassen außerhalb wird nie bemerkt.
  window.addEventListener("mouseup", () => { dragging = false; });
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    stats.events++;
    pending.rotY += (e.clientX - lastX) * 0.01; // waagrecht ziehen: um die Hochachse
    pending.rotX += (lastY - e.clientY) * 0.01; // senkrecht: umgekehrt, weil y nach unten zählt
    lastX = e.clientX;
    lastY = e.clientY;
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault(); // die Seite soll beim Zoomen nicht mitscrollen
    stats.events++;
    // Nur das Vorzeichen von deltaY verwenden. Der Betrag ist je nach Maus, Browser und deltaMode
    // mal 3, mal 100, bei Trackpads eine krumme Zahl.
    const forward = e.deltaY < 0;
    // e.buttons ist eine Bitmaske der GERADE gehaltenen Tasten (1 links, 2 rechts, 4 Rad).
    // Nicht verwechseln mit e.button (welche Taste das Event ausgelöst hat). Die Maske erspart es,
    // den Zustand der rechten Taste über mousedown/mouseup selbst mitzuführen.
    if (e.buttons & 2) {
      pending.cutSteps += forward ? -1 : 1;
      return;
    }
    // Multiplikativ: ein fester Schritt wäre bei Abstand 10 kaum sichtbar und bei 0,5 ein Sprung.
    // Faktoren lassen sich wie Summen aufsammeln, nur eben durch Multiplizieren.
    pending.zoom *= forward ? ZOOM_STEP : 1 / ZOOM_STEP;
  }, { passive: false }); // Pflicht: wheel-Listener sind sonst passiv und preventDefault() wird ignoriert

  // Zweiter Weg für den Achsenwechsel: eingebettete Vorschauen reichen Daumentasten oft nicht durch.
  window.addEventListener("keydown", (e) => {
    if (e.key === "a" || e.key === "A") pending.axisSteps++;
  });

  // ------------------------------------------------------------ einmal pro Frame anwenden
  function applyPending() {
    let changed = false;
    if (pending.rotX !== 0 || pending.rotY !== 0) {
      rotatePoints(pending.rotY, 0, 2);
      rotatePoints(pending.rotX, 1, 2);
      state.rotatedTotal += Math.abs(pending.rotX) + Math.abs(pending.rotY);
      pending.rotX = pending.rotY = 0;
      changed = true;
    }
    if (pending.zoom !== 1) {
      state.distance = Math.max(MIN_DISTANCE, state.distance * pending.zoom);
      pending.zoom = 1;
      changed = true;
    }
    if (pending.axisSteps !== 0) {
      state.axis = (state.axis + pending.axisSteps) % AXES.length;
      state.cut = 1; // neue Achse, andere Ausdehnung: der alte Wert würde alles oder nichts wegschneiden
      pending.axisSteps = 0;
      changed = true;
    }
    if (pending.cutSteps !== 0) {
      state.cut = Math.min(1, Math.max(-1, state.cut + pending.cutSteps * CUT_STEP));
      pending.cutSteps = 0;
      changed = true; // hier würde im echten Renderer die Kantenliste neu gebaut: einmal, nicht pro Rad-Event
    }
    if (changed) stats.applies++;
    return changed;
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#63abf2";
    const scale = canvas.height / 2;
    // Zum Zeichnen reicht jeder 50. Punkt; gedreht werden trotzdem alle (das ist die Last).
    for (let k = 0; k < points.length; k += 150) {
      if (points[k + state.axis] > state.cut) continue; // abgeschnitten
      const z = points[k + 2] + state.distance;
      if (z <= 0.01) continue; // hinter der Kamera
      ctx.fillRect(canvas.width / 2 + (points[k] / z) * scale, canvas.height / 2 - (points[k + 1] / z) * scale, 1.5, 1.5);
    }
    ctx.fillStyle = "#cfd6df";
    ctx.fillText(`${stats.events} Events, ${stats.applies}-mal gerechnet · Abstand ${state.distance.toFixed(2)} · Schnitt ${AXES[state.axis]} ≤ ${state.cut.toFixed(2)}`, 8, 16);
  }

  let firstFrame = true;
  function frame() {
    stats.frames++;
    // Kein Eingang, keine Arbeit: weder rechnen noch zeichnen.
    if (applyPending() || firstFrame) draw();
    firstFrame = false;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  window.inputDemo = { state, stats, pending };
})();
