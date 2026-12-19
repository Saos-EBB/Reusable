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
 * Herkunft:  eigenes Projekt (privat): lib/mail-match.ts, test/mail-match.test.ts
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node mail-zuordnung-heuristik.ts
 * Geprüft:   ja, am 2026-11-15 mit node mail-zuordnung-heuristik.ts und tsc --noEmit --strict
 *
 * Besser als jede Heuristik: beim Senden die Message-ID speichern und Antworten über die Header
 * In-Reply-To/References zuordnen. Das Muster hier ist für Altbestände, bei denen das versäumt wurde.
 */
import assert from "node:assert/strict";

export interface Application {
  id: string;
  title: string;
  company: string;
  email: string | null; // Empfängeradresse; kann fehlen (z. B. beim Neu-Einlesen verloren gegangen)
  sentAt: Date | null;
  replyReceivedAt: Date | null;
}

export interface SentMail {
  to: string[];
  subject: string;
  date: Date;
}

export interface InboxReply {
  from: string;
  subject: string;
  date: Date;
}

/** Dieselbe Regel, mit der der Betreff beim Versenden gebaut wurde. Solange Versand und Abgleich diese eine
 *  Funktion teilen, muss der Betreff nicht gespeichert werden. Ändert sich die Regel, passen alte Mails nicht mehr. */
export function expectedSubject(a: Pick<Application, "title" | "company">): string {
  return `bewerbung als ${a.title} bei ${a.company}`.toLowerCase();
}

/** "AW: [extern]- Re: Betreff " -> "betreff". Mailprogramme hängen Präfixe davor, oft mehrfach und gemischt
 *  deutsch/englisch; Firmen-Gateways setzen Tags in eckigen Klammern dazu. Darum in einer Schleife abschälen,
 *  bis sich nichts mehr ändert: ein einzelner Durchlauf erwischt "AW: [extern]- Re:" nicht. */
export function normalizeReplySubject(subject: string): string {
  let s = subject.trim();
  let prev: string;
  do {
    prev = s;
    s = s.replace(/^\s*(re|aw|antwort|wg|fwd|fw)\s*:\s*/i, "");
    s = s.replace(/^\s*\[[^\]]*\]\s*-?\s*/, "");
  } while (s !== prev);
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

const domainOf = (email: string) => email.slice(email.indexOf("@") + 1).toLowerCase();

export interface SentMatch {
  application: Application;
  mail: SentMail;
}

/** Ordnet gesendete Mails den Datensätzen OHNE sentAt zu. Bewusst kein Punktesystem: zwei klare Schlüssel
 *  (Adresse, Betreff), und wenn es mehrdeutig bleibt, wird nichts gesetzt. */
export function matchSent(mails: SentMail[], applications: Application[]): SentMatch[] {
  const open = applications.filter((a) => !a.sentAt); // nur Lücken füllen, nie einen echten Wert überschreiben
  const matches: SentMatch[] = [];
  for (const app of open) {
    const address = app.email?.toLowerCase();
    const subject = expectedSubject(app);
    const subjectHits = (m: SentMail) => m.subject.trim().toLowerCase() === subject;
    // Zwei gleichwertige Schlüssel: die Adresse kann im Datensatz fehlen, der Betreff ist immer berechenbar.
    const hits = mails.filter((m) => subjectHits(m) || (!!address && m.to.some((t) => t.toLowerCase() === address)));
    if (hits.length === 0) continue;

    // Mehrere offene Datensätze an dieselbe Adresse (zwei Stellen bei einer Firma): dann zählt nur der Betreff.
    const shared = !!address && open.filter((o) => o.email?.toLowerCase() === address).length > 1;
    const usable = shared ? hits.filter(subjectHits) : hits;
    if (usable.length === 0) continue; // mehrdeutig: lieber nichts setzen als raten

    // Die älteste Mail ist die eigentliche Bewerbung, spätere an dieselbe Adresse sind Nachfragen.
    matches.push({ application: app, mail: usable.reduce((a, b) => (a.date <= b.date ? a : b)) });
  }
  return matches;
}

export interface ReplyClassification {
  matched: { application: Application; reply: InboxReply }[];
  /** Gehört sicher zu einer der Kandidaten, aber nicht klar zu welcher. Die Entscheidung trifft ein Mensch. */
  ambiguous: { reply: InboxReply; candidateIds: string[] }[];
}

export function classifyReplies(replies: InboxReply[], applications: Application[]): ReplyClassification {
  const sent = applications.filter((a): a is Application & { email: string; sentAt: Date } => !!a.sentAt && !!a.email);
  const result: ReplyClassification = { matched: [], ambiguous: [] };

  for (const reply of replies) {
    const subject = normalizeReplySubject(reply.subject);
    // Eine Antwort kann nicht vor der Bewerbung gekommen sein. Das schließt ältere Mails derselben Firma aus.
    const possible = sent.filter((a) => a.sentAt <= reply.date);

    // (a) Betreff schlägt Domain. Firmen antworten oft von einer anderen Domain als der angeschriebenen
    //     (Tochterfirma, Bewerberportal, Weiterleitung). Aber nur bei GENAU einem Treffer.
    const bySubject = possible.filter((a) => expectedSubject(a) === subject);
    if (bySubject.length === 1) {
      result.matched.push({ application: bySubject[0]!, reply });
      continue;
    }

    // (b) Domain des Absenders gegen die Domain der angeschriebenen Adresse.
    const candidates = possible.filter((a) => domainOf(a.email) === domainOf(reply.from));
    if (candidates.length === 0) continue; // keine Verbindung: nicht anfassen, auch nicht anbieten
    const narrowed = candidates.filter((a) => expectedSubject(a) === subject);
    const single = narrowed.length === 1 ? narrowed[0] : candidates.length === 1 ? candidates[0] : undefined;
    if (single) {
      result.matched.push({ application: single, reply });
      continue;
    }

    // (c) Mehrdeutig: die noch unbeantworteten Kandidaten zur Auswahl anbieten.
    const unanswered = candidates.filter((a) => !a.replyReceivedAt);
    if (unanswered.length > 0) result.ambiguous.push({ reply, candidateIds: unanswered.map((a) => a.id) });
  }
  return result;
}

// ---- Demo ---- (Adressen nur auf example.com / example.org)
const day = (d: number) => new Date(Date.UTC(2026, 6, d));
const app = (id: string, title: string, over: Partial<Application> = {}): Application => ({
  id, title, company: "Acme", email: "jobs@example.com", sentAt: null, replyReceivedAt: null, ...over,
});
const SUBJECT_JUNIOR = "Bewerbung als Junior Developer bei Acme";

assert.equal(normalizeReplySubject(`AW: [extern]- Re:  ${SUBJECT_JUNIOR} `), SUBJECT_JUNIOR.toLowerCase());

{ // Gesendete Mails
  const junior = app("j", "Junior Developer");
  const mails: SentMail[] = [
    { to: ["jobs@example.com"], subject: "Nachfrage zu meiner Bewerbung", date: day(20) },
    { to: ["Jobs@Example.com"], subject: SUBJECT_JUNIOR, date: day(5) },
  ];
  assert.equal(matchSent(mails, [junior])[0]?.mail.date, mails[1]!.date); // die älteste, nicht die Nachfrage

  const senior = app("s", "Senior Developer"); // zweite Stelle, selbe Adresse
  const both = matchSent([mails[1]!], [junior, senior]);
  assert.deepEqual(both.map((m) => m.application.id), ["j"]); // der Betreff trennt
  assert.equal(matchSent([mails[0]!], [junior, senior]).length, 0); // geteilte Adresse, Betreff sagt nichts: nichts setzen

  assert.equal(matchSent(mails, [app("j", "Junior Developer", { sentAt: day(1) })]).length, 0); // nie überschreiben
  assert.equal(matchSent(mails, [app("j", "Junior Developer", { email: null })]).length, 1); // ohne Adresse: Betreff reicht
}

{ // Antworten
  const junior = app("j", "Junior Developer", { sentAt: day(5) });
  const senior = app("s", "Senior Developer", { sentAt: day(6) });
  const reply = (from: string, subject: string, d = 10): InboxReply => ({ from, subject, date: day(d) });

  // (a) andere Absender-Domain, aber eindeutiger Betreff
  let r = classifyReplies([reply("hr@example.org", `AW: ${SUBJECT_JUNIOR}`)], [junior, senior]);
  assert.deepEqual(r.matched.map((m) => m.application.id), ["j"]);

  // Antwort vor dem Versand kann keine Antwort sein
  r = classifyReplies([reply("jobs@example.com", `AW: ${SUBJECT_JUNIOR}`, 2)], [junior]);
  assert.equal(r.matched.length + r.ambiguous.length, 0);

  // (b) Domain passt, nur ein Kandidat: auch ein nichtssagender Betreff genügt
  r = classifyReplies([reply("hr@example.com", "Ihre Bewerbung")], [junior]);
  assert.deepEqual(r.matched.map((m) => m.application.id), ["j"]);

  // (c) Domain passt, zwei Kandidaten, Betreff sagt nichts: an den Menschen
  r = classifyReplies([reply("hr@example.com", "Ihre Bewerbung")], [junior, senior]);
  assert.equal(r.matched.length, 0);
  assert.deepEqual(r.ambiguous[0]?.candidateIds, ["j", "s"]);

  // ... schon beantwortete fallen aus der Auswahl
  r = classifyReplies([reply("hr@example.com", "Ihre Bewerbung")], [{ ...junior, replyReceivedAt: day(8) }, senior]);
  assert.deepEqual(r.ambiguous[0]?.candidateIds, ["s"]);

  // Zwei Datensätze mit GLEICHEM Betreff, Antwort von dritter Domain: weder zuordnen noch anbieten
  const twin = app("t", "Junior Developer", { sentAt: day(5), email: "office@example.net" });
  r = classifyReplies([reply("x@example.org", `Re: ${SUBJECT_JUNIOR}`)], [junior, twin]);
  assert.equal(r.matched.length + r.ambiguous.length, 0);
}
console.log("ok");
