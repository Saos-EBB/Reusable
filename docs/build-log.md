# Build-Log

Neue Einträge oben. Pro Schritt: warum es ihn gibt und was bewusst nicht gebaut wurde.

## 2026-11-22 — fix(frontend): Toast-Link nur http(s)
**Was:** Audit 🟠: `href` aus fremden Daten (Socket-Events) ging ungeprüft ins `<a>` → `javascript:` beim Klick. `safeHref()` lässt nur http/https durch, sonst Toast ohne Link.
**Nicht gebaut:** —

## 2026-11-22 — fix(frontend): safeNext vergleicht Origins statt Präfixe
**Was:** Audit 🟠: `startsWith('/') && !startsWith('//')` ließ `/\evil.com`, Tab/Zeilenumbruch (`/%09/evil.com` nach URLSearchParams) und `/.//evil.com` durch → Open Redirect nach dem Login. Jetzt `new URL(next, 'http://intern.invalid')`, nur gleicher Origin und kein `//`-Pfad, sonst Fallback. Inline-Prüfung in `spa-routen-waechter.tsx` nutzt dieselbe Funktion. Tests für alle Umgehungen.
**Nicht gebaut:** keine gemeinsame Datei für beide Varianten (Top-Level-Checks der .ts liefen beim Import).

