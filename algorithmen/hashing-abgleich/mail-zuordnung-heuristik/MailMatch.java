/*
 * Mails Datensätzen zuordnen: Adresse, rekonstruierter Betreff, mehrdeutig heißt nichts setzen
 * Wozu:      Ein Programm hat Mails verschickt (hier: Bewerbungen), aber weder Message-ID noch Betreff
 *            gespeichert. Später sollen gesendete Mails und eingehende Antworten wieder dem richtigen Datensatz
 *            zugeordnet werden. Das geht nur als Heuristik, und eine falsche Zuordnung ist schlimmer als keine.
 * Ablauf:    1. Betreff rekonstruieren: er wurde aus Titel + Firma gebaut, also lässt er sich neu berechnen.
 *            2. Antwort-Betreff bereinigen: "Re:/AW:/WG:/Fwd:" und Tags wie "[extern]-" wiederholt vorn abschälen.
 *            3. Gesendete Mails: Treffer über exakte Empfängeradresse ODER Betreff; teilen sich mehrere Datensätze
 *               die Adresse, entscheidet nur der Betreff; die älteste Mail zählt.
 *            4. Antworten: (a) Betreff passt auf genau einen Datensatz -> zugeordnet, egal welche Absender-Domain;
 *               (b) sonst Domain: genau ein Kandidat oder Betreff trennt -> zugeordnet;
 *               (c) Domain passt, aber mehrere Kandidaten -> als Kandidatenliste an den Menschen.
 *            5. Nur Lücken füllen, vorhandene Werte nie überschreiben.
 * Herkunft:  eigenes Projekt (privat): lib/mail-match.ts, test/mail-match.test.ts (TypeScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 21)
 * Starten:   java MailMatch.java
 * Geprüft:   ja, am 2026-11-15 mit java MailMatch.java
 *
 * Besser als jede Heuristik: beim Senden die Message-ID speichern und Antworten über die Header
 * In-Reply-To/References zuordnen. Das Muster hier ist für Altbestände, bei denen das versäumt wurde.
 */
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.function.Predicate;
import java.util.regex.Pattern;

public class MailMatch {
    /** email, sentAt und replyReceivedAt dürfen null sein (= nicht bekannt / noch nicht geschehen). */
    record Application(String id, String title, String company, String email, Instant sentAt, Instant replyReceivedAt) {}
    record SentMail(List<String> to, String subject, Instant date) {}
    record InboxReply(String from, String subject, Instant date) {}

    record SentMatch(Application application, SentMail mail) {}
    record ReplyMatch(Application application, InboxReply reply) {}
    /** Gehört sicher zu einem der Kandidaten, aber nicht klar zu welchem. Die Entscheidung trifft ein Mensch. */
    record AmbiguousReply(InboxReply reply, List<String> candidateIds) {}
    record ReplyClassification(List<ReplyMatch> matched, List<AmbiguousReply> ambiguous) {}

    /** Dieselbe Regel, mit der der Betreff beim Versenden gebaut wurde. Solange Versand und Abgleich diese eine
     *  Methode teilen, muss der Betreff nicht gespeichert werden. */
    static String expectedSubject(Application a) {
        return ("bewerbung als " + a.title() + " bei " + a.company()).toLowerCase(Locale.ROOT);
    }

    private static final Pattern PREFIX = Pattern.compile("^\\s*(re|aw|antwort|wg|fwd|fw)\\s*:\\s*", Pattern.CASE_INSENSITIVE);
    private static final Pattern TAG = Pattern.compile("^\\s*\\[[^\\]]*\\]\\s*-?\\s*");

    /** "AW: [extern]- Re: Betreff " -> "betreff". Mailprogramme hängen Präfixe davor, oft mehrfach; Firmen-Gateways
     *  setzen Tags in eckigen Klammern dazu. In einer Schleife abschälen, bis sich nichts mehr ändert: ein einzelner
     *  Durchlauf erwischt "AW: [extern]- Re:" nicht. */
    static String normalizeReplySubject(String subject) {
        String s = subject.strip();
        String prev;
        do {
            prev = s;
            s = PREFIX.matcher(s).replaceFirst("");
            s = TAG.matcher(s).replaceFirst("");
        } while (!s.equals(prev));
        return s.replaceAll("\\s+", " ").strip().toLowerCase(Locale.ROOT);
    }

    private static String domainOf(String email) {
        return email.substring(email.indexOf('@') + 1).toLowerCase(Locale.ROOT);
    }

    /** Ordnet gesendete Mails den Datensätzen OHNE sentAt zu. Bewusst kein Punktesystem: zwei klare Schlüssel
     *  (Adresse, Betreff), und wenn es mehrdeutig bleibt, wird nichts gesetzt. */
    static List<SentMatch> matchSent(List<SentMail> mails, List<Application> applications) {
        List<Application> open = applications.stream().filter(a -> a.sentAt() == null).toList();   // nur Lücken füllen
        List<SentMatch> matches = new ArrayList<>();
        for (Application app : open) {
            String address = app.email() == null ? null : app.email().toLowerCase(Locale.ROOT);
            String subject = expectedSubject(app);
            Predicate<SentMail> subjectHits = m -> m.subject().strip().toLowerCase(Locale.ROOT).equals(subject);
            // Zwei gleichwertige Schlüssel: die Adresse kann im Datensatz fehlen, der Betreff ist immer berechenbar.
            Predicate<SentMail> addressHits = m -> address != null && m.to().stream().anyMatch(address::equalsIgnoreCase);
            List<SentMail> hits = mails.stream().filter(subjectHits.or(addressHits)).toList();
            if (hits.isEmpty()) continue;

            // Mehrere offene Datensätze an dieselbe Adresse (zwei Stellen bei einer Firma): dann zählt nur der Betreff.
            boolean shared = address != null && open.stream().filter(o -> address.equalsIgnoreCase(o.email())).count() > 1;
            List<SentMail> usable = shared ? hits.stream().filter(subjectHits).toList() : hits;
            // Leer = mehrdeutig: lieber nichts setzen als raten. Sonst die älteste Mail: sie ist die eigentliche
            // Bewerbung, spätere an dieselbe Adresse sind Nachfragen.
            usable.stream().min(Comparator.comparing(SentMail::date)).ifPresent(mail -> matches.add(new SentMatch(app, mail)));
        }
        return matches;
    }

    static ReplyClassification classifyReplies(List<InboxReply> replies, List<Application> applications) {
        List<Application> sent = applications.stream().filter(a -> a.sentAt() != null && a.email() != null).toList();
        ReplyClassification result = new ReplyClassification(new ArrayList<>(), new ArrayList<>());

        for (InboxReply reply : replies) {
            String subject = normalizeReplySubject(reply.subject());
            Predicate<Application> subjectHits = a -> expectedSubject(a).equals(subject);
            // Eine Antwort kann nicht vor der Bewerbung gekommen sein.
            List<Application> possible = sent.stream().filter(a -> !a.sentAt().isAfter(reply.date())).toList();

            // (a) Betreff schlägt Domain. Firmen antworten oft von einer anderen Domain als der angeschriebenen
            //     (Tochterfirma, Bewerberportal, Weiterleitung). Aber nur bei GENAU einem Treffer.
            List<Application> bySubject = possible.stream().filter(subjectHits).toList();
            if (bySubject.size() == 1) {
                result.matched().add(new ReplyMatch(bySubject.get(0), reply));
                continue;
            }

            // (b) Domain des Absenders gegen die Domain der angeschriebenen Adresse.
            List<Application> candidates = possible.stream().filter(a -> domainOf(a.email()).equals(domainOf(reply.from()))).toList();
            if (candidates.isEmpty()) continue;   // keine Verbindung: nicht anfassen, auch nicht anbieten
            List<Application> narrowed = candidates.stream().filter(subjectHits).toList();
            if (narrowed.size() == 1 || candidates.size() == 1) {
                result.matched().add(new ReplyMatch((narrowed.size() == 1 ? narrowed : candidates).get(0), reply));
                continue;
            }

            // (c) Mehrdeutig: die noch unbeantworteten Kandidaten zur Auswahl anbieten.
            List<String> unanswered = candidates.stream().filter(a -> a.replyReceivedAt() == null).map(Application::id).toList();
            if (!unanswered.isEmpty()) result.ambiguous().add(new AmbiguousReply(reply, unanswered));
        }
        return result;
    }

    // ---- Demo ---- (Adressen nur auf example.com / example.org)
    private static Instant day(int d) { return Instant.parse(String.format("2026-07-%02dT00:00:00Z", d)); }

    private static Application app(String id, String title, String email, Instant sentAt) {
        return new Application(id, title, "Acme", email, sentAt, null);
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        String subjectJunior = "Bewerbung als Junior Developer bei Acme";
        check(normalizeReplySubject("AW: [extern]- Re:  " + subjectJunior + " ").equals(subjectJunior.toLowerCase(Locale.ROOT)), "Betreff schälen");

        // Gesendete Mails
        Application junior = app("j", "Junior Developer", "jobs@example.com", null);
        Application senior = app("s", "Senior Developer", "jobs@example.com", null);
        SentMail followUp = new SentMail(List.of("jobs@example.com"), "Nachfrage zu meiner Bewerbung", day(20));
        SentMail original = new SentMail(List.of("Jobs@Example.com"), subjectJunior, day(5));
        check(matchSent(List.of(followUp, original), List.of(junior)).get(0).mail() == original, "die älteste, nicht die Nachfrage");
        List<SentMatch> both = matchSent(List.of(original), List.of(junior, senior));
        check(both.size() == 1 && both.get(0).application() == junior, "der Betreff trennt");
        check(matchSent(List.of(followUp), List.of(junior, senior)).isEmpty(), "geteilte Adresse, Betreff sagt nichts");
        check(matchSent(List.of(original), List.of(app("j", "Junior Developer", "jobs@example.com", day(1)))).isEmpty(), "nie überschreiben");
        check(matchSent(List.of(original), List.of(app("j", "Junior Developer", null, null))).size() == 1, "ohne Adresse: Betreff reicht");

        // Antworten
        junior = app("j", "Junior Developer", "jobs@example.com", day(5));
        senior = app("s", "Senior Developer", "jobs@example.com", day(6));

        ReplyClassification r = classifyReplies(List.of(new InboxReply("hr@example.org", "AW: " + subjectJunior, day(10))), List.of(junior, senior));
        check(r.matched().size() == 1 && r.matched().get(0).application() == junior, "(a) andere Domain, eindeutiger Betreff");

        r = classifyReplies(List.of(new InboxReply("jobs@example.com", "AW: " + subjectJunior, day(2))), List.of(junior));
        check(r.matched().isEmpty() && r.ambiguous().isEmpty(), "vor dem Versand kann keine Antwort kommen");

        InboxReply vague = new InboxReply("hr@example.com", "Ihre Bewerbung", day(10));
        r = classifyReplies(List.of(vague), List.of(junior));
        check(r.matched().size() == 1, "(b) Domain passt, nur ein Kandidat");

        r = classifyReplies(List.of(vague), List.of(junior, senior));
        check(r.matched().isEmpty() && r.ambiguous().get(0).candidateIds().equals(List.of("j", "s")), "(c) an den Menschen");

        Application answered = new Application("j", "Junior Developer", "Acme", "jobs@example.com", day(5), day(8));
        r = classifyReplies(List.of(vague), List.of(answered, senior));
        check(r.ambiguous().get(0).candidateIds().equals(List.of("s")), "schon beantwortete fallen aus der Auswahl");

        Application twin = app("t", "Junior Developer", "office@example.net", day(5));
        r = classifyReplies(List.of(new InboxReply("x@example.org", "Re: " + subjectJunior, day(10))), List.of(junior, twin));
        check(r.matched().isEmpty() && r.ambiguous().isEmpty(), "gleicher Betreff zweimal, dritte Domain: nicht raten");
        System.out.println("ok");
    }
}
