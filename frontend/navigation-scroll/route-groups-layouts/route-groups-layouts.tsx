/*
 * Next.js Route Groups: ein Layout je Bereich (App, Auth, Onboarding, Public)
 *
 * Wozu:      Eingeloggte Seiten brauchen Navigation und Auth-Prüfung, Login-Seiten eine zentrierte
 *            Karte, Rechtstexte nur einen Footer. Statt in einem Layout per `if (pathname...)` zu
 *            verzweigen, bekommt jeder Bereich einen Ordner in runden Klammern mit eigenem layout.tsx.
 *            Der Klammer-Ordner taucht in der URL nicht auf.
 * Ablauf:    1. Ordnerbaum (App Router):
 *                 app/
 *                   layout.tsx                  Root: <html>, <body>, Schriften, globale Provider
 *                   (app)/layout.tsx            AppLayout: Auth, Navigation, Toasts
 *                   (app)/dashboard/page.tsx    -> /dashboard
 *                   (auth)/layout.tsx           AuthLayout: zentrierte Karte mit Logo
 *                   (auth)/login/page.tsx       -> /login
 *                   (onboarding)/layout.tsx     OnboardingLayout: schmale Spalte
 *                   (onboarding)/setup/page.tsx -> /setup
 *                   (public)/layout.tsx         PublicLayout: nur Footer
 *                   (public)/impressum/page.tsx -> /impressum
 *            2. Next schachtelt: RootLayout > Gruppen-Layout > page. Das Root-Layout hält nur, was
 *               wirklich überall gilt.
 *            3. Beim Wechsel innerhalb einer Gruppe bleibt deren Layout gemountet (Zustand bleibt),
 *               beim Wechsel in eine andere Gruppe wird es ausgetauscht.
 * Herkunft:  YourBrand: frontend/app/layout.tsx, frontend/app/(app)/layout.tsx,
 *            frontend/app/(auth)/layout.tsx, frontend/app/(onboarding)/layout.tsx,
 *            frontend/app/(public)/layout.tsx
 * Braucht:   next (App Router, ab 13.4), react.
 * Starten:   Nicht als eine Datei lauffähig. Jeden Abschnitt unten in die Datei legen, die in seiner
 *            Überschrift steht, und dort `export default` vor die Funktion setzen. Dann `npm run dev`.
 * Geprüft:   nein, nur Syntax geprüft (am 2026-11-15 mit `tsc --noEmit --strict --jsx react-jsx`,
 *            react 19 und Stub-Typen für next/link und next/navigation; kein Next.js gestartet).
 *
 * Fallstricke:
 *  - Zwei Gruppen dürfen nicht dieselbe URL liefern: (auth)/login/page.tsx und (public)/login/page.tsx
 *    ergeben beide /login, der Build bricht ab.
 *  - Ein Layout ohne 'use client' ist eine Server-Komponente und darf keine Hooks benutzen. Braucht es
 *    nur an einer Stelle Client-Daten (z. B. den Markennamen aus einem Context), kommt dorthin eine
 *    kleine Client-Komponente (hier <BrandName />), das Layout selbst bleibt auf dem Server.
 *  - 'use client' gilt für die ganze Datei und muss in der ersten Zeile stehen. Darum ist es unten nur
 *    als Kommentar beim AppLayout vermerkt.
 *  - Liegt die Startseite `/` in einer Gruppe, gibt es kein app/page.tsx daneben.
 *  - Mehrere Root-Layouts (jede Gruppe mit eigenem <html>) sind möglich, aber dann lädt der Wechsel
 *    zwischen den Gruppen die Seite komplett neu.
 */
import type { ReactNode } from 'react';
import Link from 'next/link';
import { notFound, usePathname } from 'next/navigation';

// ---------- Platzhalter für Teile, die im echten Projekt eigene Dateien sind ----------

/** Client-Komponente ('use client' in ihrer Datei): liest den Namen per Hook aus einem Context. */
declare function BrandName(): ReactNode;
declare function AuthProvider(props: { children: ReactNode }): ReactNode; // lädt die Sitzung, leitet sonst zu /login
declare function TopNav(): ReactNode;
declare function BottomNav(): ReactNode;
declare function Toasts(): ReactNode;
declare function GlobalProviders(props: { children: ReactNode }): ReactNode;
/** Welche Module sind eingeschaltet? Im Original kommt das aus der Mandanten-Konfiguration. */
declare function useEnabledModules(): Record<string, boolean>;

function LegalFooter() {
  return (
    <footer className="legal-footer">
      © <BrandName /> · <Link href="/impressum">Impressum</Link> · <Link href="/datenschutz">Datenschutz</Link>
    </footer>
  );
}

// ---------- app/layout.tsx (Root, Server-Komponente) ----------
// Das einzige Layout mit <html> und <body>. Hier steht nur, was jede Seite braucht:
// Sprache, Schriften, globales CSS (`import './globals.css'`), Provider ohne Bereichsbezug.
export function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="de" suppressHydrationWarning>
      <body>
        <GlobalProviders>{children}</GlobalProviders>
      </body>
    </html>
  );
}

// ---------- app/(app)/layout.tsx (eingeloggter Bereich) ----------
// 'use client'  <- erste Zeile der Datei: das Layout benutzt Hooks (Pfad, Stores).
export function AppLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const modules = useEnabledModules();

  // Erstes Pfadsegment = Modul. Ist es abgeschaltet, gibt es die Route nicht: notFound() im Layout
  // zeigt die 404-Seite für ALLE Seiten darunter, ohne dass jede page.tsx selbst prüfen muss.
  const segment = pathname.split('/')[1] ?? '';
  if (segment in modules && !modules[segment]) notFound();

  return (
    <AuthProvider>
      <div className="app-shell">
        <TopNav />
        {/* Abstand unten, weil BottomNav `fixed` ist und sonst den letzten Inhalt verdeckt. */}
        <main className="app-main">{children}</main>
        <LegalFooter />
        <BottomNav />
        <Toasts />
      </div>
    </AuthProvider>
  );
}

// ---------- app/(auth)/layout.tsx (Login, Registrierung; Server-Komponente) ----------
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-page">
      <div className="auth-card">
        <Link href="/" aria-label="Startseite" className="auth-logo">
          <BrandName />
        </Link>
        {children}
      </div>
      <LegalFooter />
    </div>
  );
}

// ---------- app/(onboarding)/layout.tsx (Einrichtungs-Assistent; Server-Komponente) ----------
// Bewusst ohne Navigation und Footer: nichts soll aus dem Assistenten herausführen.
export function OnboardingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="onboarding-page">
      <p className="onboarding-brand">
        <BrandName />
      </p>
      {children}
    </div>
  );
}

// ---------- app/(public)/layout.tsx (Impressum, Datenschutz; Server-Komponente) ----------
export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <LegalFooter />
    </>
  );
}
