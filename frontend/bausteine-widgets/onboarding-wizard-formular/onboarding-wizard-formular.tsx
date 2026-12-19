/*
 * Mehrstufiges Formular (Wizard) in React: Fortschritt, Validierung erst nach Berührung
 *
 * Wozu:      Ein langes Formular in Schritten. Fehler erscheinen erst, wenn ein Feld verlassen wurde
 *            oder „Weiter“ gedrückt wird. Der letzte Schritt speichert in fester Reihenfolge.
 * Ablauf:    1. Die Seite (Wizard) hält Schritt und gesammelte Daten; Schritte sind eigene Komponenten
 *               und bekommen `draft`, `onChange`, `onNext`.
 *            2. Der Schritt hält nur `touched`. Fehler werden bei jedem Rendern aus den Daten berechnet
 *               (reine Funktionen), nicht im Zustand gespeichert.
 *            3. onBlur setzt touched[feld]; „Weiter“ setzt alle und geht nur ohne Fehler weiter.
 *            4. Der letzte Schritt startet das Speichern in einem Effekt, genau einmal.
 * Herkunft:  YourBrand: frontend/app/(onboarding)/onboarding/page.tsx; eigenes Projekt (privat): frontend/app/(app)/shop/checkout/page.tsx
 * Braucht:   react 19, react-dom 19 (geprüft mit 19.3.1). Styling: Klassen aus onboarding-wizard-formular.css.
 * Starten:   In ein React-Projekt legen und einbinden:
 *              <Wizard api={{ uploadPhoto, addInterest, saveProfile }} />
 *            In Next.js gehört 'use client' in die erste Zeile (Zustand und Ereignisse).
 * Geprüft:   ja, am 2026-11-15: mit esbuild 0.28 gebündelt, mit Playwright 1.63 (headless Chromium) in
 *            <StrictMode> geladen: kein Fehler vor Berührung, Fehler nach blur, „Weiter“ blockiert,
 *            Zurück behält Eingaben, Speichern läuft genau einmal in der richtigen Reihenfolge;
 *            `tsc --noEmit --strict --jsx react-jsx`.
 */
import { useEffect, useId, useRef, useState } from 'react';

// Nicht `FormData` nennen: das würde den globalen Konstruktor für den Upload verdecken.
export interface ProfileDraft {
  nickname: string;
  birthdate: string; // 'JJJJ-MM-TT'
  city: string;
  interestIds: string[];
}

export interface ProfileApi {
  uploadPhoto(body: FormData): Promise<void>;
  addInterest(id: string): Promise<void>;
  saveProfile(profile: Omit<ProfileDraft, 'interestIds'>): Promise<void>;
}

// ---------- Reine Prüf-Funktionen (außerhalb der Komponenten: testbar, kein Neuaufbau je Render) ----------

type Field = 'nickname' | 'birthdate' | 'city';
const FIELDS: readonly Field[] = ['nickname', 'birthdate', 'city'];

function latestBirthdate(today = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${today.getFullYear() - 18}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
}

function validate(draft: ProfileDraft): Record<Field, string | null> {
  const { nickname, birthdate, city } = draft;
  return {
    nickname: !nickname
      ? 'Bitte einen Nickname eingeben.'
      : !/^[a-zA-Z0-9_.-]{3,30}$/.test(nickname)
        ? '3 bis 30 Zeichen: Buchstaben, Ziffern, Punkt, Binde- und Unterstrich.'
        : null,
    // ISO-Datumstexte als Text vergleichen; `new Date('JJJJ-MM-TT')` wäre UTC und am Geburtstag
    // selbst je nach Zeitzone falsch.
    birthdate: !birthdate ? 'Bitte das Geburtsdatum angeben.' : birthdate > latestBirthdate() ? 'Du musst mindestens 18 Jahre alt sein.' : null,
    city: city.trim() ? null : 'Bitte einen Ort angeben.',
  };
}

// ---------- Bausteine ----------

const TOTAL_STEPS = 3;

function ProgressBar({ step }: { step: number }) {
  const label = `Schritt ${step} von ${TOTAL_STEPS}`;
  return (
    <div className="progress-wrap">
      <p className="step-label">{label}</p>
      <div className="progress" role="progressbar" aria-label={label} aria-valuemin={1} aria-valuemax={TOTAL_STEPS} aria-valuenow={step}>
        {Array.from({ length: TOTAL_STEPS }, (_, i) => (
          <i key={i} className={i < step ? 'done' : undefined} />
        ))}
      </div>
    </div>
  );
}

// Ein Feld mit Beschriftung und EINER Meldungszeile (Hinweis oder Fehler). Die Verknüpfung über
// aria-describedby bleibt dadurch immer gültig.
function TextField(props: {
  label: string;
  hint?: string;
  error: string | null;
  inputProps: React.InputHTMLAttributes<HTMLInputElement>;
}) {
  const id = useId(); // eindeutige IDs, auch wenn das Feld mehrfach auf der Seite vorkommt
  return (
    <div className="field">
      <label htmlFor={id}>
        {props.label} <span aria-hidden="true">*</span>
      </label>
      <input id={id} aria-required="true" aria-invalid={props.error !== null} aria-describedby={`${id}-msg`} {...props.inputProps} />
      <p id={`${id}-msg`} className={props.error ? 'msg error' : 'msg'} aria-live="polite">
        {props.error ?? props.hint}
      </p>
    </div>
  );
}

// ---------- Schritt 1: Pflichtangaben ----------

function StepProfile(props: {
  draft: ProfileDraft;
  onChange: <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) => void;
  onNext: () => void;
}) {
  const { draft, onChange, onNext } = props;
  // Nur „berührt“ ist Zustand. Die Fehler selbst sind abgeleitet; sie zusätzlich zu speichern
  // hieße, zwei Quellen synchron halten zu müssen.
  const [touched, setTouched] = useState<Record<Field, boolean>>({ nickname: false, birthdate: false, city: false });
  const errors = validate(draft);
  const shown = (field: Field) => (touched[field] ? errors[field] : null);

  const bind = (field: Field): React.InputHTMLAttributes<HTMLInputElement> => ({
    name: field,
    value: draft[field],
    onChange: (e) => onChange(field, e.target.value),
    onBlur: () => setTouched((prev) => ({ ...prev, [field]: true })),
  });

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault(); // Enter im Feld soll „Weiter“ sein, kein Seiten-Reload
    setTouched({ nickname: true, birthdate: true, city: true });
    // Mit den frisch berechneten Fehlern entscheiden, nicht mit `touched`: der neue Zustand ist
    // in diesem Durchlauf noch nicht sichtbar.
    if (FIELDS.every((field) => errors[field] === null)) onNext();
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <h1>Profil anlegen</h1>
      <TextField label="Nickname" hint="3 bis 30 Zeichen." error={shown('nickname')}
        inputProps={{ ...bind('nickname'), type: 'text', maxLength: 30, autoComplete: 'username' }} />
      <TextField label="Geburtsdatum" error={shown('birthdate')}
        inputProps={{ ...bind('birthdate'), type: 'date', max: latestBirthdate(), autoComplete: 'bday' }} />
      <TextField label="Ort" error={shown('city')}
        inputProps={{ ...bind('city'), type: 'text', maxLength: 100, autoComplete: 'address-level2' }} />
      <button type="submit" className="primary">Weiter</button>
    </form>
  );
}

// ---------- Schritt 2: freiwillige Angaben ----------

const INTERESTS = [
  { id: 'music', label: 'Musik' },
  { id: 'sport', label: 'Sport' },
  { id: 'games', label: 'Spiele' },
];

function StepExtras(props: { selected: string[]; onToggle: (id: string) => void; onPhoto: (file: File | null) => void; onNext: () => void }) {
  return (
    <div>
      <h1>Noch etwas über dich</h1>
      <fieldset className="chips">
        <legend>Interessen (freiwillig)</legend>
        {INTERESTS.map(({ id, label }) => (
          <label key={id}>
            <input type="checkbox" checked={props.selected.includes(id)} onChange={() => props.onToggle(id)} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="photo">Foto (freiwillig)</label>
        {/* Datei-Inputs sind immer unkontrolliert: die Datei im Zustand der Seite ablegen. */}
        <input id="photo" type="file" accept="image/*" onChange={(e) => props.onPhoto(e.target.files?.[0] ?? null)} />
      </div>
      <button type="button" className="primary" onClick={props.onNext}>Fertig</button>
    </div>
  );
}

// ---------- Schritt 3: Speichern ----------

function StepSave({ draft, photo, api }: { draft: ProfileDraft; photo: File | null; api: ProfileApi }) {
  const [status, setStatus] = useState<'saving' | 'success' | 'error'>('saving');
  const [message, setMessage] = useState('');
  // Im Entwicklungsmodus ruft React (StrictMode) Effekte beim Einhängen zweimal auf. Ohne diese
  // Sperre gingen alle Anfragen doppelt raus. Ein Ref, weil die Sperre kein Rendern auslösen soll.
  const started = useRef(false);

  async function save() {
    setStatus('saving');
    try {
      // Reihenfolge ist fachlich: erst Foto, dann Interessen, zuletzt das Profil. Der Server prüft
      // beim Profil-Speichern die Vollständigkeit; die Interessen müssen dann schon da sein.
      if (photo) {
        const body = new FormData();
        body.append('file', photo);
        await api.uploadPhoto(body);
      }
      for (const id of draft.interestIds) await api.addInterest(id);
      const { interestIds: _ignored, ...profile } = draft;
      await api.saveProfile(profile);
      setStatus('success');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.');
      setStatus('error');
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void save();
    // Bewusst nur beim Einhängen: die Daten ändern sich in diesem Schritt nicht mehr.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (status === 'saving') return <h1 role="status">Speichern …</h1>;
  if (status === 'success') return <h1 role="status">Fertig. Willkommen, {draft.nickname}!</h1>;
  return (
    <div>
      <h1 role="alert">{message}</h1>
      {/* Die Eingaben liegen in der Seite, nicht im Schritt: Wiederholen ohne Neueingabe. */}
      <button type="button" className="primary" onClick={() => void save()}>Nochmal versuchen</button>
    </div>
  );
}

// ---------- Die Seite: hält Schritt und Daten ----------

export function Wizard({ api }: { api: ProfileApi }) {
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState<ProfileDraft>({ nickname: '', birthdate: '', city: '', interestIds: [] });
  const [photo, setPhoto] = useState<File | null>(null);

  // Generisch über den Schlüssel: update('interestIds', 'x') wäre ein Compilerfehler.
  function update<K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }
  function toggleInterest(id: string) {
    setDraft((prev) => ({
      ...prev,
      interestIds: prev.interestIds.includes(id) ? prev.interestIds.filter((x) => x !== id) : [...prev.interestIds, id],
    }));
  }
  const next = () => setStep((s) => Math.min(s + 1, TOTAL_STEPS));
  const back = () => setStep((s) => Math.max(s - 1, 1));

  return (
    <div className="wizard">
      {step < TOTAL_STEPS && <ProgressBar step={step} />}
      {step > 1 && step < TOTAL_STEPS && (
        <button type="button" className="back" onClick={back}>‹ Zurück</button>
      )}
      {/* Schritte werden bedingt gerendert, also beim Wechsel ausgehängt. Was erhalten bleiben soll
          (die Eingaben), liegt deshalb hier oben; `touched` darf mit dem Schritt verschwinden. */}
      {step === 1 && <StepProfile draft={draft} onChange={update} onNext={next} />}
      {step === 2 && <StepExtras selected={draft.interestIds} onToggle={toggleInterest} onPhoto={setPhoto} onNext={next} />}
      {step === 3 && <StepSave draft={draft} photo={photo} api={api} />}
    </div>
  );
}
