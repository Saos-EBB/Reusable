#!/usr/bin/env bash
# Foto → Manga-Look als zwei Alpha-Masken (Tinte + Raster), mit ImageMagick
#
# Wozu:      Fotos (und Videoframes) sollen auf einer Webseite wie gezeichnet aussehen, in jeder Farbvariante der
#            Seite. Statt fertig eingefärbter Bilder entstehen zwei Masken:
#              <name>-ink.webp   Linien (Kanten) + tiefste Schatten als volle Tinte
#              <name>-tone.webp  Rasterpunkte für die Mitteltöne
#            Beide schwarz, die Zeichnung steckt im Alphakanal. Die Seite färbt sie per CSS
#            (mask-image + background: var(--text) / var(--accent)). Ein Bild passt so zu jeder Palette.
# Ablauf:    1. Graustufen, Kontrast gestreckt, Transparenz wird weißes Papier.
#            2. Optional KEY=green: gesättigtes Grün (Laub, Gras) wird Papier; PROTECT schützt Personen davor.
#            3. Optional MASK (aus der .mjs daneben): Hintergrund wird Papier, Personen bekommen eine kräftige Kontur.
#               Kleine Inseln (< 1/300 des Bildes) fliegen raus, eingeschlossene Löcher werden gefüllt.
#            4. Linien: Canny-Kanten, verdickt, damit sie gezeichnet und nicht nachgezogen wirken.
#            5. Volle Schwärzen per Schwelle, Mitteltöne per Ordered-Dither als Raster.
#            6. Optional FLAT (Polygon) macht Personen darin zur flachen Silhouette, COVER (Rechteck) löscht einen
#               Bereich aus beiden Masken. So ist z. B. ein Gesicht, das nicht erkennbar sein soll, in KEINER Datei.
#            7. Weiß = Tinte → Alpha, Farbe schwarz, als WebP.
# Herkunft:  myWebLib: webLab/tools/stylize.sh
# Braucht:   bash, ImageMagick (convert/identify; mit ImageMagick 7 laufen die Aufrufe mit Hinweis "deprecated").
# Starten:   foto-zu-tinte-und-maske.sh [datei …]   (ohne Argumente: alles in assets/raw/, Ausgabe nach assets/styled/)
#            Einstellungen als Umgebungsvariablen, z. B. CALM=2.5 EDGES=15%+35% ./foto-zu-tinte-und-maske.sh foto.jpg
#            Mit Maske: node foto-zu-tinte-und-maske.mjs foto.jpg maske.png && MASK=maske.png ./foto-zu-tinte-und-maske.sh foto.jpg
# Geprüft:   ja, am 2026-12-02 mit ImageMagick 7.1.2 an einem erzeugten Testbild (Verlauf mit Formen): ohne
#            Maske, mit MASK + FLAT + COVER und mit KEY=green; beide WebP-Masken entstehen, COVER-Bereich ist leer.
#
# Reihenfolge der Bild-Pipeline: .mjs (Personenmaske) → .sh (Tinte + Raster) oder .py (Schraffur statt Raster).
set -euo pipefail

RAW=${RAW:-assets/raw}
OUT=${OUT:-assets/styled}
MAX=${MAX:-1600}        # längste Seite in px
LINE=${LINE:-1.6}       # Strichstärke: Dilatations-Radius der Kanten
DOT=${DOT:-h6x6a}       # Rastermuster (ImageMagick-Ordered-Dither-Map)
SHADOW=${SHADOW:-16%}   # dunkler als das wird volle Tinte
CALM=${CALM:-0.8}       # Weichzeichnen vor den Kanten: höher = weniger Linien in unruhigem Hintergrund (Laub, Gras)
EDGES=${EDGES:-8%+22%}  # Canny-Schwellen: höher = nur kräftige Kanten
KEY=${KEY:-}            # "green": Laub und Gras werden Papier (Außenaufnahmen)
KEYCLOSE=${KEYCLOSE:-6} # wie viel der Grün-Key schluckt: kleiner erhält dünne Dinge (ein Skateboard)
PROTECT=${PROTECT:-}    # Personenmaske, die der Grün-Key nicht anfassen darf
MASK=${MASK:-}          # Personenmaske aus der .mjs: Hintergrund wird Papier, Personen bekommen eine Kontur
OUTLINE=${OUTLINE:-3}   # Konturbreite um die Maske
GROW=${GROW:-0}         # Maske um so viele px wachsen lassen (das Modell schneidet Ohren und Finger zu knapp)
LEVEL=${LEVEL:-}        # z. B. "0%,70%": Töne innerhalb der Maske neu spreizen (dunkles Fell, Gegenlicht)
COVER=${COVER:-}        # "x,y,b,h" in ganzen % des Bildes: aus beiden Masken gelöscht; die Seite kann dort etwas
                        # darüberlegen (z. B. über ein Gesicht, das nicht erkennbar sein soll)
FLAT=${FLAT:-}          # Polygon "x,y x,y …" in % des Bildes (braucht MASK): Personen darin werden flache
                        # Silhouette, keine Linien oder Punkte innen, nichts zu erkennen

mkdir -p "$OUT"
files=("$@")
[ ${#files[@]} -eq 0 ] && files=("$RAW"/*)

for f in "${files[@]}"; do
  [ -f "$f" ] || continue
  name=$(basename "${f%.*}")
  tmp=$(mktemp -d)

  # grau, Kontrast gestreckt, Transparenz zählt als weißes Papier
  convert "$f" -auto-orient -resize "${MAX}x${MAX}>" -background white -alpha remove \
    -colorspace Gray -auto-level "$tmp/gray.png"

  # Grün-Key: gesättigte grüne Flächen werden weißes Papier, bevor irgendetwas gezeichnet wird
  if [ "$KEY" = green ]; then
    convert "$f" -auto-orient -resize "${MAX}x${MAX}>" -fx "(hue>0.1 && hue<0.55 && saturation>0.07) ? 1 : 0" \
      -colorspace Gray -morphology Open Disk:2 -morphology Close "Disk:$KEYCLOSE" -blur 0x2 -threshold 50% "$tmp/key.png"
    if [ -n "$PROTECT" ]; then
      convert "$PROTECT" -colorspace Gray -resize "$(identify -format %wx%h "$tmp/key.png")!" -threshold 50% \
        -morphology Dilate Disk:4 -negate "$tmp/protect.png"
      convert "$tmp/key.png" "$tmp/protect.png" -compose darken -composite "$tmp/key.png"
    fi
    convert "$tmp/gray.png" "$tmp/key.png" -compose lighten -composite "$tmp/gray.png"
  fi

  # Personenmaske: alles andere wird Papier, die Personen bekommen eine Kontur
  if [ -n "$MASK" ]; then
    size=$(identify -format %wx%h "$tmp/gray.png")
    # Inseln unter 1/300 des Bildes (Fehltreffer) raus, Löcher schließen, Kanten glätten
    convert "$MASK" -colorspace Gray -resize "$size!" -threshold 50% \
      -define connected-components:area-threshold=$(( $(identify -format "%w*%h" "$tmp/gray.png") / 300 )) \
      -define connected-components:mean-color=true -connected-components 8 \
      -morphology Close Disk:12 -blur 0x1.5 -threshold 50% "$tmp/mask.png"
    # eingeschlossene Löcher füllen: was der Bildrand per Flood-Fill nicht erreicht, gehört zur Person
    convert "$tmp/mask.png" -bordercolor black -border 1 -fill white -draw "color 0,0 floodfill" -shave 1x1 -negate "$tmp/holes.png"
    convert "$tmp/mask.png" "$tmp/holes.png" -compose lighten -composite "$tmp/mask.png"
    [ "$GROW" != 0 ] && convert "$tmp/mask.png" -morphology Dilate "Disk:$GROW" "$tmp/mask.png"
    [ -n "$LEVEL" ] && convert "$tmp/gray.png" -level "$LEVEL" "$tmp/gray.png"
    convert "$tmp/gray.png" \( "$tmp/mask.png" -negate \) -compose lighten -composite "$tmp/gray.png"
    convert "$tmp/mask.png" -morphology EdgeOut "Disk:$OUTLINE" "$tmp/outline.png"
  fi

  # Linien: Canny-Kanten, verdickt, damit sie getuscht wirken
  convert "$tmp/gray.png" -blur "0x$CALM" -canny "0x1.2+$EDGES" -morphology Dilate "Disk:$LINE" "$tmp/lines.png"

  # volle Schwärzen
  convert "$tmp/gray.png" -threshold "$SHADOW" -negate "$tmp/solid.png"

  # Raster für die Mitteltöne (helle Flächen bleiben Papier)
  convert "$tmp/gray.png" -level 18%,88% -ordered-dither "$DOT" -negate "$tmp/dots.png"

  # Tinten-Ebene: Linien + volle Schwärzen (+ Kontur)
  convert "$tmp/lines.png" "$tmp/solid.png" -compose lighten -composite "$tmp/ink.png"
  [ -n "$MASK" ] && convert "$tmp/ink.png" "$tmp/outline.png" -compose lighten -composite "$tmp/ink.png"

  # Silhouette: in FLAT-Polygon ∩ Person keine Tinte, die Raster-Ebene voll gefüllt
  if [ -n "$FLAT" ] && [ -n "$MASK" ]; then
    W=$(identify -format %w "$tmp/gray.png"); H=$(identify -format %h "$tmp/gray.png")
    pts=$(for p in $FLAT; do echo -n "$((W*${p%,*}/100)),$((H*${p#*,}/100)) "; done)
    convert -size "${W}x${H}" xc:black -fill white -draw "polygon $pts" "$tmp/rect.png"
    convert "$tmp/rect.png" "$tmp/mask.png" -compose darken -composite "$tmp/flat.png"
    convert "$tmp/ink.png" \( "$tmp/flat.png" -negate \) -compose darken -composite "$tmp/ink.png"
    convert "$tmp/flat.png" -morphology EdgeIn "Disk:$OUTLINE" "$tmp/flat-edge.png"
    convert "$tmp/ink.png" "$tmp/flat-edge.png" -compose lighten -composite "$tmp/ink.png"
    convert "$tmp/dots.png" "$tmp/flat.png" -compose lighten -composite "$tmp/dots.png"
  fi
  # COVER: von diesem Rechteck bleibt in keiner der beiden Masken etwas übrig
  if [ -n "$COVER" ]; then
    IFS=, read -r cx cy cw ch <<< "$COVER"
    W=$(identify -format %w "$tmp/gray.png"); H=$(identify -format %h "$tmp/gray.png")
    box="rectangle $((W*cx/100)),$((H*cy/100)) $((W*(cx+cw)/100)),$((H*(cy+ch)/100))"
    for part in ink dots; do convert "$tmp/$part.png" -fill black -draw "$box" "$tmp/$part.png"; done
  fi

  # weiß = Tinte → Alpha; Farbe schwarz
  for part in ink dots; do
    convert "$tmp/$part.png" -alpha copy -channel RGB -evaluate set 0 +channel \
      -define webp:lossless=false -quality 80 -define webp:alpha-quality=60 "$tmp/$part.webp"
  done
  mv "$tmp/ink.webp" "$OUT/$name-ink.webp"
  mv "$tmp/dots.webp" "$OUT/$name-tone.webp"
  rm -r "$tmp"
  echo "$name → $OUT/$name-ink.webp, $name-tone.webp"
done
