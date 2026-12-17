#!/usr/bin/env bash
# JSONL-Funde aus kleinen lokalen Modellen retten: Aufruf aus einer Shell-Pipeline
#
# Wozu:      Shell-Pipelines (wie ARTEXLight) holen die Modellantwort per curl/jq und brauchen danach nur
#            "Antwortdatei rein, saubere JSONL-Datei raus". Die Logik steht im Python-Modul daneben.
# Herkunft:  Saos' eigener Code: ARTEXLight, lib/common.sh (al_extract_json <infile> <outfile>)
# Braucht:   bash, python3 ≥ 3.9
# Starten:   ./jsonl-zeilen-reparieren-kleine-modelle.sh antwort.txt funde.jsonl [--pflicht titel,beweis]
#            Exit 0, wenn mindestens ein Fund gerettet wurde, sonst 1 (wie [ -s "$ansout" ] im Original).
# Geprüft:   ja, am 2026-12-17 aus jsonl-zeilen-reparieren-kleine-modelle.demo.py heraus (bash 5); kein shellcheck
set -euo pipefail
ein="$1" aus="$2"; shift 2
python3 -I "$(dirname "$0")/jsonl-zeilen-reparieren-kleine-modelle.py" "$@" < "$ein" > "$aus"
[ -s "$aus" ]
