/*
 * Modulgrenzen an den POMs prüfen: kein mod-* hängt an einem anderen mod-*
 * Wozu:      Die Startreihenfolge (ModuleLoader.java) regelt nur, wer vorher startet. Damit Module sich nicht
 *            doch direkt importieren, prüft ein Test die Maven-POMs: ein mod-* darf von Kern und Ports abhängen,
 *            nie von einem anderen mod-*. Ein Verstoß fällt so im Build auf, nicht erst im Review.
 * Ablauf:    1. pom.xml mit dem JDK-XML-Parser lesen, DOCTYPE verboten (kein XXE).
 *            2. Alle <dependency> sammeln, auch in Profilen, aber nicht in <dependencyManagement> oder in Plugins.
 *            3. artifactId und scope nur aus direkten Kindern lesen (sonst zählt <exclusions><exclusion><artifactId>).
 *            4. Regel: keine artifactId beginnt mit "mod-". Im Projekt als JUnit-Test über alle mod-<name>/pom.xml
 *               (Files.list(root), Name beginnt mit mod-); dort zusätzlich: ports hat nur test-Abhängigkeiten.
 * Grenzen:   Prüft nur deklarierte Abhängigkeiten. Wer per Reflection oder über einen gemeinsamen Classpath
 *            (Shade-JAR) an Klassen eines anderen Moduls kommt, fällt hier nicht auf; dafür z. B. ArchUnit.
 * Herkunft:  YourBrand.Java: kernel/src/test/java/yb/kernel/arch/ModuleDependencyRulesTest.java (dort JUnit über echte
 *            POMs, hier main mit Beispiel-POMs als Strings)
 * Braucht:   JDK 21+, sonst nichts
 * Starten:   java -ea ModuleBoundariesCheck.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea ModuleBoundariesCheck.java (JDK 25)
 */
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import javax.xml.parsers.DocumentBuilderFactory;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

public final class ModuleBoundariesCheck {

    record Dep(String artifactId, String scope) {}

    static List<Dep> deps(String pomXml) throws Exception {
        var f = DocumentBuilderFactory.newInstance();
        f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        var b = f.newDocumentBuilder();
        b.setErrorHandler(new org.xml.sax.helpers.DefaultHandler()); // wirft, statt nach stderr zu schreiben
        var doc = b.parse(new ByteArrayInputStream(pomXml.getBytes(StandardCharsets.UTF_8)));
        List<Dep> out = new ArrayList<>();
        NodeList ds = doc.getElementsByTagName("dependency");
        for (int i = 0; i < ds.getLength(); i++) {
            Element d = (Element) ds.item(i);
            if (!insideOf(d, "dependencyManagement") && !insideOf(d, "plugin")) {
                out.add(new Dep(child(d, "artifactId"), child(d, "scope")));
            }
        }
        return out;
    }

    /** Liefert die verbotenen Abhängigkeiten eines mod-*-POMs (leer = ok). */
    static List<String> violations(String pomXml) throws Exception {
        return deps(pomXml).stream().map(Dep::artifactId).filter(a -> a.startsWith("mod-")).toList();
    }

    private static boolean insideOf(Node n, String tag) {
        for (Node p = n.getParentNode(); p != null; p = p.getParentNode()) {
            if (p instanceof Element e && e.getTagName().equals(tag)) return true;
        }
        return false;
    }

    private static String child(Element e, String tag) {
        for (Node c = e.getFirstChild(); c != null; c = c.getNextSibling()) {
            if (c instanceof Element k && k.getTagName().equals(tag)) return k.getTextContent().strip();
        }
        return "";
    }

    static String pom(String body) {
        return "<project><artifactId>mod-chat</artifactId>" + body + "</project>";
    }

    static String dep(String artifactId, String extra) {
        return "<dependency><groupId>x</groupId><artifactId>" + artifactId + "</artifactId>" + extra + "</dependency>";
    }

    public static void main(String[] args) throws Exception {
        String ok = pom("<dependencies>" + dep("kernel", "<scope>provided</scope>") + dep("ports", "")
                + dep("junit-jupiter", "<scope>test</scope><exclusions><exclusion><artifactId>mod-legacy</artifactId>"
                + "</exclusion></exclusions>") + "</dependencies>"
                + "<dependencyManagement><dependencies>" + dep("mod-auth", "") + "</dependencies></dependencyManagement>"
                + "<build><plugins><plugin><artifactId>p</artifactId><dependencies>" + dep("mod-tools", "")
                + "</dependencies></plugin></plugins></build>");
        assert violations(ok).isEmpty() : violations(ok);
        assert deps(ok).size() == 3 && deps(ok).get(0).scope().equals("provided");

        String direct = pom("<dependencies>" + dep("kernel", "") + dep("mod-auth", "") + "</dependencies>");
        assert violations(direct).equals(List.of("mod-auth"));

        String inProfile = pom("<profiles><profile><dependencies>" + dep("mod-media", "<scope>test</scope>")
                + "</dependencies></profile></profiles>");
        assert violations(inProfile).equals(List.of("mod-media")) : "auch test-Scope und Profile zählen";

        try {
            deps("<!DOCTYPE p [<!ENTITY x SYSTEM \"file:///etc/passwd\">]><project>&x;</project>");
            throw new AssertionError("DOCTYPE hätte abgelehnt werden müssen");
        } catch (org.xml.sax.SAXParseException expected) {
            // gewollt
        }
        System.out.println("ModuleBoundariesCheck: alle Prüfungen bestanden");
    }
}
