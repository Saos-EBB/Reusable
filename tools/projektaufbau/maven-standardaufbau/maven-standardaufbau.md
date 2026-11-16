# Maven-Projekt: Ordneraufbau und `mvn test`

> **Wozu:** Maven erwartet Quelltext und Tests an festen Orten. Hält man sich daran, braucht die `pom.xml` fast
> keine Einstellungen, und `mvn test` übersetzt alles und führt die JUnit-Tests aus. Ohne Build-Werkzeug
> (`javac *.java`) geht es nur, solange es keine Abhängigkeiten wie JUnit gibt.
> **Ablauf:** 1. Ordnerbaum wie unten anlegen. 2. `pom.xml` mit Java-Version, JUnit und Surefire. 3. Klasse nach
> `src/main/java/<paket>/`, Testklasse nach `src/test/java/<dasselbe paket>/`. 4. `mvn test`.
> **Herkunft:** java-learning: `ausbildung-uebungen/README.md`, `ausbildung-uebungen/pom.xml`, Ordner
> `ausbildung-uebungen/src/main/java/` und `src/test/java/`, `src/test/java/LinkedLists/src/MyQueueTest.java` (Anfang)
> **Braucht:** JDK 17+, Maven 3.9 (geprüft mit 3.9.11), JUnit Jupiter 5.11.4, maven-surefire-plugin 3.5.2.
> Beim ersten Lauf lädt Maven Plugins und JUnit aus dem Netz nach `~/.m2/repository`.
> **Starten:** `mvn test` im Ordner mit der `pom.xml`.
> **Geprüft:** ja, am 2026-11-16: Projekt aus den Blöcken unten und `BoundedQueue.java` in einem Temp-Ordner
> aufgebaut, `mvn -q test` lief durch (3 Tests, 0 Fehler); ein absichtlich falscher Test ließ den Build scheitern.

## Aufbau

```
mein-projekt/
├── pom.xml                                  Bauplan: Koordinaten, Java-Version, Abhängigkeiten
├── src/
│   ├── main/java/demo/queue/
│   │   └── BoundedQueue.java                package demo.queue;   (kommt ins fertige JAR)
│   └── test/java/demo/queue/
│       └── BoundedQueueTest.java            package demo.queue;   (nur für Tests, nie im JAR)
└── target/                                  alles Erzeugte; gehört in .gitignore
```

Regeln, die Maven voraussetzt:

- **Paket = Ordnerpfad** unterhalb von `src/main/java` bzw. `src/test/java`. `package demo.queue;` liegt in
  `demo/queue/`. Im Herkunftsprojekt hieß ein Paket `LinkedLists.src`, weil ein alter Projektordner samt seinem
  `src` hineinkopiert wurde: Das funktioniert, solange Ordner und `package`-Zeile übereinstimmen, liest sich aber
  falsch. Paketnamen klein schreiben, kein `src` im Namen.
- **Tests spiegeln den Pfad der Klasse.** Gleicher Paketname in `src/test/java` heißt: Der Test sieht auch
  paketsichtbare Methoden (ohne `public`), ohne dass sie in die öffentliche Schnittstelle müssen.
- **Testklassen heißen `*Test`** (auch `Test*`, `*Tests`, `*TestCase`). Andere Namen übersieht Surefire stillschweigend:
  `mvn test` meldet dann Erfolg mit „Tests run: 0".
- `src/main/resources` und `src/test/resources` sind die Orte für Nicht-Java-Dateien (landen im Klassenpfad).

## pom.xml

```xml
<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <groupId>org.example</groupId>
    <artifactId>queue-demo</artifactId>
    <version>1.0-SNAPSHOT</version>

    <properties>
        <!-- release statt source/target: prüft zusätzlich, dass nur APIs dieser Java-Version benutzt werden -->
        <maven.compiler.release>17</maven.compiler.release>
        <!-- ohne diese Zeile nimmt Maven die Kodierung des Rechners und warnt bei jedem Build -->
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>

    <dependencies>
        <dependency>
            <groupId>org.junit.jupiter</groupId>
            <artifactId>junit-jupiter</artifactId>
            <version>5.11.4</version>
            <!-- test: steht nur beim Übersetzen und Ausführen der Tests im Klassenpfad -->
            <scope>test</scope>
        </dependency>
    </dependencies>

    <build>
        <plugins>
            <!-- Surefire führt die Tests aus. Version festlegen: Erst ab 2.22 erkennt es JUnit 5,
                 mit einer zu alten Standardversion laufen 0 Tests und der Build ist trotzdem grün. -->
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-surefire-plugin</artifactId>
                <version>3.5.2</version>
            </plugin>
        </plugins>
    </build>
</project>
```

Was am Herkunftsprojekt zu korrigieren war (dort lief es trotzdem, darum fällt es nicht auf):

- `<version>RELEASE</version>` bei JUnit: nimmt bei jedem Build die gerade neueste Version. Der Build ist damit nicht
  wiederholbar und kann von einem Tag auf den anderen brechen. Immer eine feste Nummer eintragen.
- Dieselbe Abhängigkeit stand dreimal untereinander (jede IDE-Schnellkorrektur „Add JUnit to classpath" fügt sie neu
  ein). Maven warnt nur. Einmal reicht.
- Die Java-Version in der pom muss zum installierten JDK passen: Steht dort 25 und es läuft ein JDK 21, bricht der
  Build mit „release version 25 not supported" ab.

## Die Testklasse

`src/test/java/demo/queue/BoundedQueueTest.java` (die Klasse dazu: `BoundedQueue.java` in diesem Ordner):

```java
package demo.queue;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.NoSuchElementException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

// Klasse und Methoden brauchen in JUnit 5 kein public.
class BoundedQueueTest {
    private BoundedQueue queue;

    // Vor JEDEM Test eine frische Schlange: Tests dürfen nicht voneinander abhängen,
    // die Reihenfolge ist nicht garantiert.
    @BeforeEach
    void setUp() {
        queue = new BoundedQueue(2);
    }

    @Test
    void dequeueReturnsOldestFirst() {
        queue.enqueue(10);
        queue.enqueue(20);
        // Reihenfolge der Argumente: erst erwartet, dann tatsächlich. Vertauscht stimmt die Fehlermeldung nicht.
        assertEquals(10, queue.dequeue(), "das zuerst eingefügte Element kommt zuerst");
        assertEquals(1, queue.size());
    }

    @Test
    void fullQueueRejectsAndReportsNoFreeSlots() {
        assertTrue(queue.enqueue(1));
        assertTrue(queue.enqueue(2));
        assertFalse(queue.enqueue(3));
        // freeSlots() ist paketsichtbar: geht nur, weil der Test im selben Paket liegt.
        assertEquals(0, queue.freeSlots());
    }

    @Test
    void dequeueOnEmptyQueueThrows() {
        assertThrows(NoSuchElementException.class, () -> queue.dequeue());
    }
}
```

## Befehle

| Befehl | Was passiert |
|---|---|
| `mvn test` | übersetzt `main` und `test`, führt alle Tests aus; Exit-Code ≠ 0 bei rotem Test |
| `mvn -q test` | dasselbe ohne das Protokoll, zeigt nur Fehler |
| `mvn -Dtest=BoundedQueueTest test` | nur eine Testklasse |
| `mvn -Dtest='BoundedQueueTest#dequeueOnEmptyQueueThrows' test` | nur eine Methode |
| `mvn package` | Tests + JAR nach `target/` |
| `mvn clean` | löscht `target/` (hilft, wenn alte `.class`-Dateien stören) |

Die Phasen bauen aufeinander auf: `package` führt immer auch `test` aus, `test` immer auch `compile`.
Ausführliche Fehlerberichte je Testklasse liegen unter `target/surefire-reports/`.

## Wann sinnvoll

- Sobald es eine Abhängigkeit gibt (JUnit reicht schon) oder mehr als ein Paket.
- Wenn IDE, Kommandozeile und CI dasselbe Ergebnis liefern sollen.

## Wann nicht

- Einzeldatei-Übungen: `java Datei.java` oder `javac *.java` sind schneller und brauchen kein Netz.
