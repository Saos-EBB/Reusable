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
 * Herkunft:  eigenes Projekt (privat): lib/mail-match.ts, test/mail-match.test.ts (TypeScript, hier nach C# übertragen)
 * Braucht:   .NET 8 (records, Top-Level-Statements, nullable aktiviert)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 *
 * Besser als jede Heuristik: beim Senden die Message-ID speichern und Antworten über die Header
 * In-Reply-To/References zuordnen. Das Muster hier ist für Altbestände, bei denen das versäumt wurde.
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

// ---- Demo ---- (Adressen nur auf example.com / example.org)
DateTimeOffset Day(int d) => new(2026, 7, d, 0, 0, 0, TimeSpan.Zero);
const string SubjectJunior = "Bewerbung als Junior Developer bei Acme";
Check(MailMatch.NormalizeReplySubject($"AW: [extern]- Re:  {SubjectJunior} ") == SubjectJunior.ToLowerInvariant(), "Betreff schälen");

// Gesendete Mails
var junior = new Application("j", "Junior Developer");
var senior = new Application("s", "Senior Developer");
var followUp = new SentMail(new[] { "jobs@example.com" }, "Nachfrage zu meiner Bewerbung", Day(20));
var original = new SentMail(new[] { "Jobs@Example.com" }, SubjectJunior, Day(5));
Check(ReferenceEquals(MailMatch.MatchSent(new[] { followUp, original }, new[] { junior })[0].Mail, original), "die älteste, nicht die Nachfrage");
Check(MailMatch.MatchSent(new[] { original }, new[] { junior, senior }).Select(m => m.Application.Id).SequenceEqual(new[] { "j" }), "der Betreff trennt");
Check(MailMatch.MatchSent(new[] { followUp }, new[] { junior, senior }).Count == 0, "geteilte Adresse, Betreff sagt nichts");
Check(MailMatch.MatchSent(new[] { original }, new[] { junior with { SentAt = Day(1) } }).Count == 0, "nie überschreiben");
Check(MailMatch.MatchSent(new[] { original }, new[] { junior with { Email = null } }).Count == 1, "ohne Adresse: Betreff reicht");

// Antworten
junior = junior with { SentAt = Day(5) };
senior = senior with { SentAt = Day(6) };
InboxReply Reply(string from, string subject, int d = 10) => new(from, subject, Day(d));

var r = MailMatch.ClassifyReplies(new[] { Reply("hr@example.org", $"AW: {SubjectJunior}") }, new[] { junior, senior });
Check(r.Matched.Select(m => m.Application.Id).SequenceEqual(new[] { "j" }), "(a) andere Domain, eindeutiger Betreff");

r = MailMatch.ClassifyReplies(new[] { Reply("jobs@example.com", $"AW: {SubjectJunior}", 2) }, new[] { junior });
Check(r.Matched.Count == 0 && r.Ambiguous.Count == 0, "vor dem Versand kann keine Antwort kommen");

r = MailMatch.ClassifyReplies(new[] { Reply("hr@example.com", "Ihre Bewerbung") }, new[] { junior });
Check(r.Matched.Count == 1, "(b) Domain passt, nur ein Kandidat");

r = MailMatch.ClassifyReplies(new[] { Reply("hr@example.com", "Ihre Bewerbung") }, new[] { junior, senior });
Check(r.Matched.Count == 0 && r.Ambiguous[0].CandidateIds.SequenceEqual(new[] { "j", "s" }), "(c) an den Menschen");

r = MailMatch.ClassifyReplies(new[] { Reply("hr@example.com", "Ihre Bewerbung") }, new[] { junior with { ReplyReceivedAt = Day(8) }, senior });
Check(r.Ambiguous[0].CandidateIds.SequenceEqual(new[] { "s" }), "schon beantwortete fallen aus der Auswahl");

var twin = new Application("t", "Junior Developer", Email: "office@example.net", SentAt: Day(5));
r = MailMatch.ClassifyReplies(new[] { Reply("x@example.org", $"Re: {SubjectJunior}") }, new[] { junior, twin });
Check(r.Matched.Count == 0 && r.Ambiguous.Count == 0, "gleicher Betreff zweimal, dritte Domain: nicht raten");
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public sealed record Application(
    string Id, string Title, string Company = "Acme",
    string? Email = "jobs@example.com",          // Empfängeradresse; kann fehlen
    DateTimeOffset? SentAt = null, DateTimeOffset? ReplyReceivedAt = null);

public sealed record SentMail(IReadOnlyList<string> To, string Subject, DateTimeOffset Date);
public sealed record InboxReply(string From, string Subject, DateTimeOffset Date);

public sealed record SentMatch(Application Application, SentMail Mail);
public sealed record ReplyMatch(Application Application, InboxReply Reply);
/// Gehört sicher zu einem der Kandidaten, aber nicht klar zu welchem. Die Entscheidung trifft ein Mensch.
public sealed record AmbiguousReply(InboxReply Reply, IReadOnlyList<string> CandidateIds);
public sealed record ReplyClassification(List<ReplyMatch> Matched, List<AmbiguousReply> Ambiguous);

public static class MailMatch
{
    private static readonly Regex Prefix = new(@"^\s*(re|aw|antwort|wg|fwd|fw)\s*:\s*", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex Tag = new(@"^\s*\[[^\]]*\]\s*-?\s*");
    private static readonly Regex Spaces = new(@"\s+");

    // OrdinalIgnoreCase statt ToLower()-Vergleichen: unabhängig von der eingestellten Kultur (türkisches I).
    private static bool Same(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    /// Dieselbe Regel, mit der der Betreff beim Versenden gebaut wurde. Solange Versand und Abgleich diese eine
    /// Methode teilen, muss der Betreff nicht gespeichert werden.
    public static string ExpectedSubject(Application a) => $"bewerbung als {a.Title} bei {a.Company}".ToLowerInvariant();

    /// "AW: [extern]- Re: Betreff " -> "betreff". Mailprogramme hängen Präfixe davor, oft mehrfach; Firmen-Gateways
    /// setzen Tags in eckigen Klammern dazu. In einer Schleife abschälen, bis sich nichts mehr ändert: ein einzelner
    /// Durchlauf erwischt "AW: [extern]- Re:" nicht.
    public static string NormalizeReplySubject(string subject)
    {
        string s = subject.Trim(), prev;
        do
        {
            prev = s;
            s = Prefix.Replace(s, "", 1);
            s = Tag.Replace(s, "", 1);
        } while (s != prev);
        return Spaces.Replace(s, " ").Trim().ToLowerInvariant();
    }

    private static string DomainOf(string email) => email[(email.IndexOf('@') + 1)..].ToLowerInvariant();

    /// Ordnet gesendete Mails den Datensätzen OHNE SentAt zu. Bewusst kein Punktesystem: zwei klare Schlüssel
    /// (Adresse, Betreff), und wenn es mehrdeutig bleibt, wird nichts gesetzt.
    public static List<SentMatch> MatchSent(IReadOnlyList<SentMail> mails, IReadOnlyList<Application> applications)
    {
        var open = applications.Where(a => a.SentAt is null).ToList();   // nur Lücken füllen, nie überschreiben
        var matches = new List<SentMatch>();
        foreach (Application app in open)
        {
            string? address = app.Email;
            string subject = ExpectedSubject(app);
            bool SubjectHits(SentMail m) => Same(m.Subject.Trim(), subject);
            // Zwei gleichwertige Schlüssel: die Adresse kann im Datensatz fehlen, der Betreff ist immer berechenbar.
            var hits = mails.Where(m => SubjectHits(m) || (address is not null && m.To.Any(t => Same(t, address)))).ToList();
            if (hits.Count == 0) continue;

            // Mehrere offene Datensätze an dieselbe Adresse (zwei Stellen bei einer Firma): dann zählt nur der Betreff.
            bool shared = address is not null && open.Count(o => o.Email is not null && Same(o.Email, address)) > 1;
            var usable = shared ? hits.Where(SubjectHits).ToList() : hits;
            if (usable.Count == 0) continue;   // mehrdeutig: lieber nichts setzen als raten

            // Die älteste Mail ist die eigentliche Bewerbung, spätere an dieselbe Adresse sind Nachfragen.
            matches.Add(new SentMatch(app, usable.MinBy(m => m.Date)!));
        }
        return matches;
    }

    public static ReplyClassification ClassifyReplies(IReadOnlyList<InboxReply> replies, IReadOnlyList<Application> applications)
    {
        var sent = applications.Where(a => a.SentAt is not null && a.Email is not null).ToList();
        var result = new ReplyClassification(new List<ReplyMatch>(), new List<AmbiguousReply>());

        foreach (InboxReply reply in replies)
        {
            string subject = NormalizeReplySubject(reply.Subject);
            bool SubjectHits(Application a) => ExpectedSubject(a) == subject;
            // Eine Antwort kann nicht vor der Bewerbung gekommen sein.
            var possible = sent.Where(a => a.SentAt <= reply.Date).ToList();

            // (a) Betreff schlägt Domain. Firmen antworten oft von einer anderen Domain als der angeschriebenen
            //     (Tochterfirma, Bewerberportal, Weiterleitung). Aber nur bei GENAU einem Treffer.
            var bySubject = possible.Where(SubjectHits).ToList();
            if (bySubject.Count == 1)
            {
                result.Matched.Add(new ReplyMatch(bySubject[0], reply));
                continue;
            }

            // (b) Domain des Absenders gegen die Domain der angeschriebenen Adresse.
            var candidates = possible.Where(a => DomainOf(a.Email!) == DomainOf(reply.From)).ToList();
            if (candidates.Count == 0) continue;   // keine Verbindung: nicht anfassen, auch nicht anbieten
            var narrowed = candidates.Where(SubjectHits).ToList();
            if (narrowed.Count == 1 || candidates.Count == 1)
            {
                result.Matched.Add(new ReplyMatch((narrowed.Count == 1 ? narrowed : candidates)[0], reply));
                continue;
            }

            // (c) Mehrdeutig: die noch unbeantworteten Kandidaten zur Auswahl anbieten.
            var unanswered = candidates.Where(a => a.ReplyReceivedAt is null).Select(a => a.Id).ToList();
            if (unanswered.Count > 0) result.Ambiguous.Add(new AmbiguousReply(reply, unanswered));
        }
        return result;
    }
}
