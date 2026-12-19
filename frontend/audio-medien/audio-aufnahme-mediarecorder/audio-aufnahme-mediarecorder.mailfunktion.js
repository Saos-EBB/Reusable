/*
 * Server-Funktion zur Audio-Aufnahme: Base64 annehmen, prüfen und als Mail-Anhang an sich selbst schicken
 * (Variante „Vanilla: Base64 an Serverless-Funktion, die es als Mail-Anhang verschickt“)
 *
 * Wozu:      Für ein kleines Familien- oder Hobbyprojekt lohnt kein Dateispeicher. Die Aufnahme aus dem
 *            Browser kommt als JSON, die Funktion prüft sie streng und schickt sie als Anhang an eine
 *            feste eigene Adresse. Im Mailtext steht gleich der ffmpeg-Befehl zum Einsortieren.
 * Ablauf:    1. Nur POST. Felder lesen: word, type, data (Base64).
 *            2. Prüfen: Wort nur Buchstaben/Leerzeichen/Bindestrich, Typ aus fester Liste, Größe begrenzt.
 *            3. Dateinamen aus dem geprüften Wort bauen.
 *            4. Mail mit Anhang verschicken (Empfänger steht fest in der Umgebung, nie im Formular).
 * Herkunft:  eigenes Projekt (privat): web/api/_mail.js, web/api/senden.js, web/api/neu.js
 * Braucht:   Node 22. Für echten Versand: nodemailer und die Umgebungsvariablen MAIL_USER,
 *            MAIL_APP_PASSWORD, MAIL_TO. Die Demo verschickt nichts.
 * Starten:   node audio-aufnahme-mediarecorder.mailfunktion.js      (Demo mit Attrappe statt Mailversand)
 *            Auf einer Serverless-Plattform (Stil Vercel): als api/send.js ablegen, `export default handler`.
 * Geprüft:   ja, am 2026-11-15 mit node audio-aufnahme-mediarecorder.mailfunktion.js (Node 22) und über die
 *            HTML-Seite in Chromium. Der echte Versand mit nodemailer wurde nicht ausgeführt.
 */

// MIME-Typ (ohne ";codecs=…") -> Dateiendung. Alles andere wird abgelehnt.
const EXTENSION = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' }
// Die Plattform nimmt Bodies bis etwa 4,5 MB. Darunter bleiben, sonst kommt die Anfrage gar nicht an.
const MAX_BASE64 = 4_000_000
const TARGET_DIR = '~/aufnahmen'

// Das Wort landet im Dateinamen, im Mailtext und in einem Shell-Befehl. Deshalb eine Erlaubt-Liste:
// \p{L} = Buchstaben jeder Sprache (mit Flag u), dazu Leerzeichen und Bindestrich, höchstens 40 Zeichen.
// Damit sind "../", Anführungszeichen, ";" und Zeilenumbrüche ausgeschlossen.
export function validWord(word) {
  return typeof word === 'string' && /^\p{L}[\p{L} -]{0,39}$/u.test(word)
}

export function validBase64(data) {
  return typeof data === 'string' && data.length > 0 && data.length <= MAX_BASE64
}

/** "Tante Bär" -> "tante-baer": Dateinamen ohne Umlaute und Leerzeichen. */
export function slug(name) {
  return name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/ /g, '-')
}

/** Datum als JJJJ-MM-TT in fester Zeitzone. Der Server läuft in UTC, kurz nach Mitternacht wäre es sonst gestern. */
export function today(now = new Date()) {
  // Das schwedische Format ist ISO-artig; so braucht es keine Datumsbibliothek.
  return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
}

/** Befehl für den Mailtext: Anhang nach OGG wandeln, Stille am Anfang abschneiden, Lautstärke angleichen. */
export function convertCommand(attachment, word) {
  const dir = `${TARGET_DIR}/${slug(word)}`
  return `mkdir -p ${dir} && ffmpeg -i ${attachment} -af "silenceremove=1:0:-50dB,loudnorm" ${dir}/${today()}.ogg`
}

// Echter Versand. nodemailer wird erst hier geladen, damit Demo und Tests ohne das Paket laufen.
async function sendMail(mail) {
  const { default: nodemailer } = await import('nodemailer')
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_APP_PASSWORD },
  })
  // Absender und Empfänger kommen nur aus der Umgebung. So lässt sich die Funktion nicht als
  // Mailschleuder an fremde Adressen benutzen.
  return transport.sendMail({ from: process.env.MAIL_USER, to: process.env.MAIL_TO, ...mail })
}

/**
 * `send` ist austauschbar, damit sich die Funktion ohne Mailserver testen lässt.
 * req/res wie bei Vercel: req.body ist schon geparst, res.status(n).json(...).
 * Im echten Einsatz gehört davor noch eine Anmeldung (Cookie prüfen), sonst kann jeder Mails auslösen.
 */
export function createHandler(send = sendMail) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).end()
    const { word, type, data } = req.body ?? {}
    // "audio/webm;codecs=opus" -> "audio/webm". Object.hasOwn statt `in`, sonst gilt "constructor" als Treffer.
    const base = String(type).split(';')[0]
    if (!validWord(word) || !Object.hasOwn(EXTENSION, base) || !validBase64(data)) return res.status(400).end()

    const filename = `${slug(word)}.${EXTENSION[base]}`
    await send({
      subject: `Neue Aufnahme: ${word}`,
      text: `Umwandeln und ablegen:\n${convertCommand(filename, word)}\n`,
      attachments: [{ filename, content: Buffer.from(data, 'base64') }],
    })
    return res.status(200).json({ ok: true })
  }
}

export default createHandler()

// ---------------------------------------------------------------------------------------------
// Demo: läuft nur beim direkten Start, nicht beim Import durch die Plattform.
// ---------------------------------------------------------------------------------------------
if (process.argv[1]?.endsWith('audio-aufnahme-mediarecorder.mailfunktion.js')) {
  const assert = (await import('node:assert/strict')).default
  const sent = []
  const handler = createHandler(async (mail) => void sent.push(mail))
  const call = async (method, body) => {
    const res = { code: 0, status(code) { this.code = code; return this }, json() { return this }, end() { return this } }
    await handler({ method, body }, res)
    return res.code
  }
  const data = Buffer.from('nur ein paar Bytes').toString('base64')

  assert.equal(await call('GET'), 405)
  assert.equal(await call('POST', { word: 'Tante Bär', type: 'audio/webm;codecs=opus', data }), 200)
  assert.equal(sent[0].attachments[0].filename, 'tante-baer.webm')
  assert.match(sent[0].text, /^mkdir -p ~\/aufnahmen\/tante-baer && ffmpeg -i tante-baer\.webm .*\d{4}-\d\d-\d\d\.ogg$/m)
  assert.equal(await call('POST', { word: '../../etc; rm -rf', type: 'audio/webm', data }), 400)
  assert.equal(await call('POST', { word: 'Affe', type: 'text/html', data }), 400)
  assert.equal(await call('POST', { word: 'Affe', type: 'constructor', data }), 400)
  assert.equal(await call('POST', { word: 'Affe', type: 'audio/mp4', data: 'x'.repeat(MAX_BASE64 + 1) }), 400)
  assert.equal(sent.length, 1)
  assert.equal(today(new Date('2026-01-01T23:30:00Z')), '2026-01-02') // in Berlin ist schon der nächste Tag
  console.log('ok: Prüfungen, Dateiname, ffmpeg-Befehl, Datum in fester Zeitzone')
}
