/*
 * Einmal-Seite (Ersteinrichtung): Status auf dem Server prüfen und umleiten, bevor HTML rausgeht
 *
 * Wozu:      Eine Seite, die nur einmal Sinn hat (erstes Admin-Konto anlegen, Installations-Assistent),
 *            soll danach nicht mehr erscheinen. Prüft man das erst im Browser (useEffect + router.push),
 *            blitzt das Formular kurz auf und ist ohne JS sogar benutzbar. In einer Server Component
 *            fragt die Seite den Status beim Backend und ruft redirect(), bevor überhaupt HTML entsteht.
 * Ablauf:    1. `dynamic = 'force-dynamic'`: pro Anfrage rendern, nie beim Build vorrendern (sonst stünde
 *               der Status vom Build-Zeitpunkt für immer fest) und fetch mit `cache: 'no-store'`.
 *            2. Backend über die INTERNE Adresse fragen (Container-Netz), nicht über die öffentliche URL.
 *            3. Fertig eingerichtet → redirect('/login') (wirft intern, daher nicht in try/catch).
 *            4. Backend nicht erreichbar → Formular trotzdem zeigen; die eigentliche Sperre liegt im
 *               Backend (es lehnt eine zweite Einrichtung ab). Die Umleitung ist Komfort.
 * Herkunft:  myWebLib: skeletons/s4-community/frontend/app/(auth)/setup/page.tsx
 * Braucht:   next 16 (App Router), react 19. Im Projekt als app/setup/page.tsx; SetupForm ist eine
 *            eigene Client Component mit dem Formular.
 * Starten:   im Next-Projekt `npm run dev`, dann /setup aufrufen.
 * Geprüft:   teilweise, am 2026-12-02: tsc --strict --jsx preserve gegen next 16.2.4 und react 19 (mit einer
 *            Platzhalter-SetupForm). Nicht in einem laufenden Next-Server geprüft.
 */
import { redirect } from 'next/navigation'
import SetupForm from './SetupForm'

const backendInternalUrl = process.env.BACKEND_INTERNAL_URL ?? 'http://localhost:3000'

export const dynamic = 'force-dynamic'

export default async function SetupPage() {
  let complete = false
  try {
    const res = await fetch(`${backendInternalUrl}/api/v1/setup/status`, { cache: 'no-store' })
    if (res.ok) complete = Boolean(((await res.json()) as { setupComplete?: boolean }).setupComplete)
  } catch {
    // Backend nicht erreichbar: Formular zeigen, das Backend lehnt eine doppelte Einrichtung ohnehin ab.
  }
  // Außerhalb des try: redirect() wirft absichtlich einen besonderen Fehler, den Next abfängt.
  // In einem catch würde er verschluckt und die Umleitung fände nie statt.
  if (complete) redirect('/login')
  return <SetupForm />
}
