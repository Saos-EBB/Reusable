/*
 * Mehrstufiges Formular (Wizard): Fortschritt, Validierung erst nach Berührung, Speichern in fester Reihenfolge
 *
 * Wozu:      Ein langes Formular wird in Schritte geteilt. Fehler sollen nicht schon beim ersten Anblick
 *            rot leuchten, sondern erst, wenn ein Feld verlassen wurde oder jemand „Weiter“ drückt.
 *            Am Ende werden mehrere Server-Aufrufe in einer fachlich festen Reihenfolge ausgeführt.
 * Ablauf:    1. Ein Zustand hält Schritt, gesammelte Daten und `touched` (welche Felder berührt wurden).
 *            2. Prüf-Funktionen sind rein: (Daten) → Fehlertext oder null. Kein DOM, leicht testbar.
 *            3. blur setzt touched[feld]; angezeigt wird ein Fehler nur, wenn touched UND Fehler.
 *            4. „Weiter“ setzt alle Felder des Schritts auf touched und geht nur ohne Fehler weiter.
 *            5. Letzter Schritt: saveAll() ruft Foto → Interessen → Profil nacheinander auf.
 * Herkunft:  YourBrand: frontend/app/(onboarding)/onboarding/page.tsx; eigenes Projekt (privat): frontend/app/(app)/shop/checkout/page.tsx
 * Braucht:   nichts. Geprüft mit Node 22 und TypeScript 6. Gehört zu onboarding-wizard-formular.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 onboarding-wizard-formular.ts
 *            (erzeugt onboarding-wizard-formular.js neben der HTML-Datei), dann die HTML-Datei über
 *            einen lokalen Server öffnen, z. B. `python3 -m http.server` (Module laden nicht über file://).
 *            Nur die Logik: node onboarding-wizard-formular.ts
 * Geprüft:   ja, am 2026-11-15 mit `node onboarding-wizard-formular.ts`, `tsc --noEmit --strict` und,
 *            übersetzt, mit Playwright 1.63 (headless Chromium): kein Fehler vor Berührung, Fehler nach
 *            blur, „Weiter“ blockiert bei Fehlern, Zurück behält Eingaben, Speicherreihenfolge stimmt.
 */

// Fallstrick beim Namen: Der eigene Typ darf NICHT `FormData` heißen. Das verdeckt in dieser Datei
// den globalen Konstruktor, den man für den Datei-Upload braucht (`new FormData()` unten).
export interface ProfileDraft {
  nickname: string;
  birthdate: string; // 'JJJJ-MM-TT', so liefert es <input type="date">
  city: string;
  gender: string; // optional, '' = keine Angabe
  interestIds: string[];
}

export type RequiredField = 'nickname' | 'birthdate' | 'city';

// ---------- Reine Prüf-Funktionen ----------

const NICKNAME_RE = /^[a-zA-Z0-9_.-]{3,30}$/;

export function validateNickname(value: string): string | null {
  if (!value) return 'Bitte einen Nickname eingeben.';
  if (value.length < 3) return 'Mindestens 3 Zeichen.';
  if (value.length > 30) return 'Höchstens 30 Zeichen.';
  if (!NICKNAME_RE.test(value)) return 'Nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich.';
  return null;
}

/** Spätestes erlaubtes Geburtsdatum als 'JJJJ-MM-TT' (heute vor `years` Jahren, Ortszeit). */
export function latestBirthdate(today: Date, years = 18): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${today.getFullYear() - years}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
}

// Das Original rechnete mit `new Date('JJJJ-MM-TT') <= cutoff`. Das liest das Datum als UTC-Mitternacht
// und vergleicht mit einem Zeitpunkt in Ortszeit: am 18. Geburtstag selbst hängt das Ergebnis von der
// Zeitzone ab. ISO-Datumstexte lassen sich einfach als Text vergleichen, ganz ohne Zeitzonen.
export function validateBirthdate(value: string, today: Date): string | null {
  if (!value) return 'Bitte das Geburtsdatum angeben.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Ungültiges Datum.';
  if (value > latestBirthdate(today)) return 'Du musst mindestens 18 Jahre alt sein.';
  return null;
}

export function validateCity(value: string): string | null {
  return value.trim() ? null : 'Bitte einen Ort angeben.';
}

export function validateStep(draft: ProfileDraft, today: Date): Record<RequiredField, string | null> {
  return {
    nickname: validateNickname(draft.nickname),
    birthdate: validateBirthdate(draft.birthdate, today),
    city: validateCity(draft.city),
  };
}

// ---------- Speichern ----------

export interface ProfileApi {
  uploadPhoto(body: FormData): Promise<void>;
  addInterest(id: string): Promise<void>;
  saveProfile(profile: Omit<ProfileDraft, 'interestIds'>): Promise<void>;
}

// Die Reihenfolge ist fachlich, nicht kosmetisch: Im Original prüft der Server beim Speichern des
// Profils, ob es vollständig ist (inklusive Interessen), und schaltet es dann frei. Kämen die
// Interessen danach, bliebe das Profil unfertig. Darum nacheinander mit await, kein Promise.all.
export async function saveAll(draft: ProfileDraft, photo: File | null, api: ProfileApi): Promise<void> {
  if (photo) {
    const body = new FormData(); // der globale Konstruktor, siehe Hinweis oben
    body.append('file', photo);
    await api.uploadPhoto(body);
  }
  for (const id of draft.interestIds) await api.addInterest(id);
  const { interestIds: _ignored, ...profile } = draft;
  await api.saveProfile(profile);
}

// ---------- Verdrahtung mit dem DOM (onboarding-wizard-formular.html) ----------

const FIELDS: readonly RequiredField[] = ['nickname', 'birthdate', 'city'];
const TOTAL_STEPS = 3;

function mountWizard(form: HTMLFormElement, api: ProfileApi): void {
  const draft: ProfileDraft = { nickname: '', birthdate: '', city: '', gender: '', interestIds: [] };
  const touched: Record<RequiredField, boolean> = { nickname: false, birthdate: false, city: false };
  let step = 1;

  const $ = <T extends HTMLElement>(selector: string): T => form.querySelector<T>(selector)!;
  const input = (name: string): HTMLInputElement => form.elements.namedItem(name) as HTMLInputElement;

  // Ohne max zeigt der Datumswähler auch morgen an; die Prüfung bleibt trotzdem nötig, weil sich
  // max durch Tippen umgehen lässt.
  input('birthdate').max = latestBirthdate(new Date());

  function render(): void {
    form.querySelectorAll<HTMLElement>('[data-step]').forEach((section) => {
      section.hidden = Number(section.dataset.step) !== step;
    });
    // Der letzte Schritt ist nur noch „Speichern …“: dort kein Fortschritt und kein Zurück mehr.
    $('.progress-wrap').hidden = step === TOTAL_STEPS;
    $('#back').hidden = step === 1 || step === TOTAL_STEPS;
    $('#step-label').textContent = `Schritt ${step} von ${TOTAL_STEPS}`;
    const bar = $('.progress');
    bar.setAttribute('aria-valuenow', String(step));
    bar.querySelectorAll('i').forEach((segment, i) => segment.classList.toggle('done', i < step));

    const errors = validateStep(draft, new Date());
    for (const field of FIELDS) {
      const error = touched[field] ? errors[field] : null;
      const message = $(`#${field}-msg`);
      // Dasselbe Element zeigt Hinweis oder Fehler. So bleibt aria-describedby am Feld immer gültig.
      message.textContent = error ?? message.dataset.hint ?? '';
      message.classList.toggle('error', error !== null);
      input(field).setAttribute('aria-invalid', String(error !== null));
    }
  }

  // input: Daten übernehmen. blur: Feld gilt als berührt. Beides delegiert am Formular.
  // `focusout` statt `blur`, weil blur nicht nach oben steigt und sich nicht delegieren lässt.
  form.addEventListener('input', () => {
    draft.nickname = input('nickname').value;
    draft.birthdate = input('birthdate').value;
    draft.city = input('city').value;
    draft.gender = (form.elements.namedItem('gender') as HTMLSelectElement).value;
    draft.interestIds = [...form.querySelectorAll<HTMLInputElement>('[name=interest]:checked')].map((c) => c.value);
    render();
  });
  form.addEventListener('focusout', (event) => {
    const name = (event.target as HTMLInputElement).name as RequiredField;
    if (FIELDS.includes(name)) {
      touched[name] = true;
      render();
    }
  });

  $('#back').addEventListener('click', () => {
    step = Math.max(1, step - 1);
    render();
  });

  // Enter in einem Textfeld löst submit aus; das behandeln wir wie „Weiter“.
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (step === 1) {
      for (const field of FIELDS) touched[field] = true; // jetzt dürfen alle Fehler sichtbar sein
      const errors = validateStep(draft, new Date());
      const firstBad = FIELDS.find((field) => errors[field] !== null);
      render();
      if (firstBad) {
        input(firstBad).focus(); // zum ersten Problem springen statt nur rot zu färben
        return;
      }
    }
    step += 1;
    render();
    if (step === TOTAL_STEPS) void save();
  });

  async function save(): Promise<void> {
    const status = $('#save-status');
    const retry = $('#retry');
    retry.hidden = true;
    status.textContent = 'Speichern …';
    try {
      await saveAll(draft, input('photo').files?.[0] ?? null, api);
      status.textContent = `Fertig. Willkommen, ${draft.nickname}!`;
    } catch (error) {
      // Eingaben bleiben im Zustand erhalten: „Nochmal versuchen“ statt von vorn.
      status.textContent = error instanceof Error ? error.message : 'Speichern fehlgeschlagen.';
      retry.hidden = false;
    }
  }
  $('#retry').addEventListener('click', () => void save());

  render();
}

// ---------- Start: im Browser die Seite verdrahten, in Node die Logik prüfen ----------

if (typeof document !== 'undefined') {
  // Demo-API ohne Netz: schreibt jeden Aufruf in die Liste #log. In echt stehen hier fetch-Aufrufe.
  // Die Prüfung im Browser ist nur schnelle Rückmeldung; der Server muss alles noch einmal prüfen.
  const log = (text: string): Promise<void> =>
    new Promise((resolve) => {
      const item = document.createElement('li');
      item.textContent = text;
      document.querySelector('#log')!.append(item);
      setTimeout(resolve, 50);
    });
  mountWizard(document.querySelector<HTMLFormElement>('#wizard')!, {
    uploadPhoto: () => log('Foto hochladen'),
    addInterest: (id) => log(`Interesse ${id}`),
    saveProfile: (profile) => log(`Profil speichern: ${profile.nickname}, ${profile.city}`),
  });
} else {
  // Eigene Mini-Prüfungen statt node:assert: so übersetzt tsc die Datei für den Browser, ohne
  // dass @types/node installiert sein muss.
  const fail = (message: string): never => {
    throw new Error(message);
  };
  const assert = {
    ok: (value: unknown, message = 'ok'): void => void (value || fail(message)),
    equal: (a: unknown, b: unknown, message = ''): void => void (a === b || fail(`${message} ${String(a)} !== ${String(b)}`)),
    deepEqual: (a: unknown, b: unknown, message = ''): void => assert.equal(JSON.stringify(a), JSON.stringify(b), message),
    match: (text: string, pattern: RegExp, message = ''): void => void (pattern.test(text) || fail(`${message} ${text}`)),
  };
  const today = new Date(2026, 10, 15); // 15.11.2026 Ortszeit

  assert.equal(validateNickname(''), 'Bitte einen Nickname eingeben.');
  assert.equal(validateNickname('ab'), 'Mindestens 3 Zeichen.');
  assert.match(validateNickname('mit leer')!, /Nur Buchstaben/);
  assert.equal(validateNickname('max_m.99'), null);

  assert.equal(latestBirthdate(today), '2008-11-15');
  assert.equal(validateBirthdate('2008-11-15', today), null, 'am 18. Geburtstag erlaubt');
  assert.match(validateBirthdate('2008-11-16', today)!, /18 Jahre/);
  assert.equal(validateCity('   '), 'Bitte einen Ort angeben.');

  const calls: string[] = [];
  const api: ProfileApi = {
    uploadPhoto: async () => void calls.push('photo'),
    addInterest: async (id) => void calls.push(`interest:${id}`),
    saveProfile: async (profile) => void calls.push(`profile:${Object.keys(profile).join(',')}`),
  };
  const draft: ProfileDraft = { nickname: 'max', birthdate: '2000-01-01', city: 'Graz', gender: '', interestIds: ['a', 'b'] };
  await saveAll(draft, new File(['x'], 'p.png'), api);
  assert.deepEqual(calls, ['photo', 'interest:a', 'interest:b', 'profile:nickname,birthdate,city,gender']);

  console.log('ok: Prüf-Funktionen und Speicherreihenfolge');
}
