# Aufteilung in drei Pakete: Oberfläche, Logik, Daten

```
Wozu:      Ein- und Ausgabe, Regeln und Datenhaltung trennen, damit sich jedes Teil einzeln ändern und
           testen lässt.
Ablauf:    1. Daten (Persistierung): Modelle, Enums, Einlesen, Ablage. Kennt niemanden.
           2. Logik: Spielablauf und Berechnung. Kennt die Daten, aber keine konkrete Oberfläche.
           3. Oberfläche (UI): Eingabe, Menüs, Ausgabe. Kennt Logik und Daten.
           4. Der Einstiegspunkt baut die Teile zusammen.
Herkunft:  eigenes Projekt (privat): README.md („Architecture Overview“), src/Logik/GameEngine.java,
           src/Logik/BattleLogic.java, src/Logik/DmgCalc.java, src/UI/Menu.java,
           src/Persistierung/PokemonData.java
Braucht:   nichts
Starten:   siehe LayeredGame.java (lauffähige Kleinfassung, die die Trennung durchhält)
Geprüft:   Text nicht ausführbar; das Beispiel daneben ist geprüft (siehe dessen Kopf)
```

## Problem

In einem kleinen Konsolenprogramm landet schnell alles in einer Klasse: Eingabe lesen, rechnen,
Datei einlesen, ausgeben. Dann lässt sich die Schadensformel nur prüfen, indem man das Spiel von Hand
durchspielt; eine andere Oberfläche (GUI, Web) hieße, alles neu zu schreiben; und jede Änderung am
Dateiformat zieht sich durch den ganzen Code.

## Lösung

Drei Pakete mit je einer Aufgabe und einer festen Richtung der Abhängigkeiten:

| Schicht | Paket in pkemn | Aufgabe | darf kennen |
|---|---|---|---|
| Oberfläche | `src.UI` | Eingabe, Menüs, ASCII-Art, Farben | Logik, Daten |
| Logik | `src.Logik` | Spielschleife, Kampfrunden, Schadensberechnung | Daten |
| Daten | `src.Persistierung` | Modelle, Enums, Zeilen einlesen, Ablage | niemanden |

Der Einstiegspunkt (`Main`) erzeugt nur die `GameEngine`; diese verdrahtet die anderen Teile.

Damit die Logik der Oberfläche etwas mitteilen kann, ohne sie zu kennen, definiert die Logikschicht
ein kleines Interface (im Beispiel `BattleOutput`), das die Oberfläche implementiert. So zeigt die
Abhängigkeit weiter von oben nach unten. Das fehlt im Original und ist der Kern der Kleinfassung.

## Aufbau

```
src/
├── Main.java                 # erzeugt GameEngine, sonst nichts
├── UI/
│   ├── Menu.java             # Eingaben lesen, Auswahl anbieten
│   └── Art.java              # Farben, Rahmen, ASCII-Art
├── Logik/
│   ├── GameEngine.java       # Spielschleife, verdrahtet die Teile
│   ├── BattleLogic.java      # Rundenablauf, Statuseffekte
│   ├── DmgCalc.java          # reine Formeln
│   └── ShortTermMemory.java  # Zustand eines Kampfes
└── Persistierung/
    ├── Pokemon.java, Attack.java, Effect.java   # Modelle und Enum
    └── PokemonData.java                         # einlesen, nach ID/Name ablegen
```

```
Soll:      UI ──► Logik ──► Daten              (Rückmeldung an die UI über ein Interface der Logik)

Ist (pkemn, die Abweichungen sind das Lehrreiche):
           BattleLogic ──► System.out.println, new Menu()     Logik druckt selbst und erzeugt UI
           Menu ─────────► PokemonData                         UI greift an der Logik vorbei auf Daten
           überall ──────► new …()                             nichts wird hereingereicht
           Menu, GameEngine: je ein eigener new Scanner(System.in)
```

Was davon zu lernen ist:

- **`DmgCalc` ist die Stelle, an der es stimmt:** reine Rechnung, keine Ausgabe, kein Zustand. Sie
  ließe sich ohne Konsole testen. So sollte die ganze Logikschicht aussehen.
- **Logik, die druckt, ist an die Konsole gebunden.** `BattleLogic` ruft `System.out.println` und
  erzeugt ein `Menu`. Besser: die Logik meldet Ereignisse an ein Interface; die Oberfläche entscheidet,
  wie sie aussehen.
- **`new` statt Hereinreichen.** Jede Klasse erzeugt ihre Mitspieler selbst. Dadurch kann ein Test
  nichts ersetzen. Besser: Abhängigkeiten im Konstruktor übergeben und nur im Einstiegspunkt bauen.
- **Mehrere `Scanner` auf `System.in`.** Jeder puffert für sich und schluckt Eingaben des anderen.
  Genau einen anlegen und weitergeben.
- **Zufall und Uhr** gehören wie die Konsole an den Rand: ein `Random` hereinreichen, dann ist ein
  Kampf im Test wiederholbar.

## Wann sinnvoll

- Schon bei kleinen Programmen, sobald es Regeln gibt, die man prüfen will.
- Wenn absehbar ist, dass Oberfläche oder Datenquelle wechseln (Konsole → GUI, Datei → Datenbank).
- Als erste Ordnung in Lernprojekten: drei Pakete sind leicht zu merken und zu begründen.

## Wann nicht

- Wegwerf-Skripte und sehr kleine Werkzeuge: drei Pakete für fünfzig Zeilen sind Zeremonie.
- Große Anwendungen mit vielen Fachgebieten: dort schneidet man zuerst nach Fachgebiet (Modul pro
  Thema) und schichtet innerhalb des Moduls; drei große Schichten über alles werden zu Sammelbecken.

## Nachteile

- Die Trennung hält sich nicht von selbst. Nichts hindert die Logik daran, `System.out` zu benutzen;
  ohne Disziplin (oder ein Werkzeug wie ArchUnit, oder getrennte Module) verwischt sie, wie in pkemn.
- Mehr Dateien und Durchreichen: eine kleine Änderung („zeige zusätzlich X an“) berührt oft alle
  drei Schichten.
- Die Schichten sagen nichts über das Fachliche. „Logik“ wird schnell zum Ort für alles, was nicht
  eindeutig UI oder Daten ist.
- Das Modell (hier `Pokemon` mit `setHp`) wandert veränderlich durch alle Schichten; wer es wo ändert,
  ist nicht festgelegt.

## Herkunft

- **pkemn:** `README.md`, Abschnitt „Architecture Overview“: „The project is split into three layers“
  mit der Tabelle UI / Logic / Data. Eine Begründung für die Aufteilung steht dort nicht.
  → Grund nicht dokumentiert. Die Abweichungen (druckende Logik, `new` überall, mehrere Scanner) sind
  im Code zu sehen, in der Doku aber nicht erwähnt.
