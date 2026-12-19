# llama-server auf einem 16-GB-Laptop ohne GPU: Flags, die RAM sparen, und was sie gemessen bringen

```
Wozu:      Ein 4B-Modell (Gemma 4 E4B, Q4_K_M) lokal als OpenAI-kompatibler Server neben Browser und IDE, ohne dass
           der Rechner ins Swappen kommt. Die llama.cpp-Defaults sind für Server mit viel RAM gedacht.
Ablauf:    1. Nur auf 127.0.0.1 lauschen, ohne Web-UI, ein Slot.
           2. Gewichte nicht umpacken, kein Prompt-Cache im Host-RAM, wenige SWA-Checkpoints.
           3. Server nur bei Bedarf starten, nach 30 min ohne Tokens wieder stoppen (Watchdog).
Herkunft:  eigenes Projekt (privat): system/config.yaml (runtime.extra_args), system/runtime.py, system/README.md
           ("Measured resources"); Core Ultra 5 125U, 16 GB, Windows 11, llama.cpp CPU-Build
Braucht:   llama.cpp llama-server, ein GGUF-Modell
Starten:   siehe Befehl unten
Geprüft:   ja, Messwerte vom 2026-11-26 (lai start-model, lai ask, Task-Manager/psutil)
```

## Befehl

```
llama-server -m models/gemma-4-E4B-it-Q4_K_M.gguf --host 127.0.0.1 --port 8080 --alias gemma-4-e4b \
  -c 4096 -ngl 0 \
  --no-webui --parallel 1 --no-repack --reasoning off --cache-ram 0 --ctx-checkpoints 2
```

## Was jedes Flag tut

| Flag | Default | Warum geändert | Gemessen |
|---|---|---|---|
| `--host 127.0.0.1` | 127.0.0.1 | ausdrücklich setzen und im Starter prüfen: nie `0.0.0.0` | `netstat`: nur 127.0.0.1:8080, keine ausgehende Verbindung |
| `--parallel 1` | 4 Slots | ein Nutzer; jeder Slot kostet KV-Cache | - |
| `--no-repack` | Gewichte werden für die CPU zusätzlich umgepackt | zweite Kopie der Gewichte im RAM | 3B-Modell: 2.0 statt 3.3 GB, gleich schnell oder schneller |
| `--reasoning off` | Modell-abhängig | Qwen3.5 "denkt" sonst unsichtbar Hunderte Tokens vor jeder Antwort | Gemma: egal; bei Qwen spart es die versteckten Tokens |
| `--cache-ram 0` | Prompt-Cache bis 8 GB im Host-RAM | wuchs bei RAG-Fragen (jedes Mal anderer Kontext) und brachte nichts | Server 3 GB → **7.3 GB** nach ~30 Fragen; mit Flag bleibt er bei ~3.3 GB |
| `--ctx-checkpoints 2` | 32 pro Slot | Gemma nutzt Sliding-Window-Attention; jeder Checkpoint ist ein Snapshot | zusammen mit `--cache-ram 0` gemessen (siehe Zeile darüber) |
| `-c 4096` | Modell-Maximum | KV-Cache wächst linear; für RAG mit ~3000 Tokens Quellen reicht 4k | - |
| `--no-webui` | eingebaute UI an | eigene UI, weniger Angriffsfläche | - |
| `-ngl 0`, Threads Default | - | CPU-first, GPU-Layer erst wenn ein GPU-Build nachweislich stabil läuft; Threads: llama.cpp-Default (12) war am schnellsten | - |

## Zahlen (Gemma 4 E4B Q4_K_M, CPU)

- Start 5.6 s, Stopp 1.2 s, Server ~3.1-3.3 GB RAM.
- Prompt lesen ~130 Tokens/s, erzeugen ~10 Tokens/s. Bei RAG ist **das Lesen der Quellen** die meiste Wartezeit
  (3000 Tokens ≈ 25 s), nicht die Antwort. Darum lieber weniger, bessere Abschnitte (siehe
  `llm/suche-rag/kontext-packen-und-zitate-pruefen`).
- Akku: ~110 statt ~130 Tokens/s. **Energiesparmodus: 2-4x langsamer.** Wenn Antworten plötzlich ewig dauern,
  zuerst Netzteil/Energiemodus prüfen.

## Fallstricke

- Download-Flags (`-hf`, `--model-url`, `--hf-repo`) im Starter ablehnen: sonst lädt der Server still aus dem Netz.
- Den Prompt-Cache bemerkt man erst nach einer Weile: RAM des Server-Prozesses über eine Sitzung beobachten,
  nicht nur direkt nach dem Start.
- Unter Windows den Server mit `CREATE_NO_WINDOW` starten, sonst geht ein Konsolenfenster auf.
