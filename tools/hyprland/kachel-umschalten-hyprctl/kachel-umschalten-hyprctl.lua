--[[
Kachel-Fenster per Skript öffnen/schließen: die Fensterregeln dazu (Hyprland-Lua)

Wozu:      Das Skript kachel-umschalten-hyprctl.sh startet nur ein Terminal mit fester Klasse
           und Titel. Wo das Fenster landet, wie groß es ist und wie es sich verhält, legt die
           Hyprland-Konfig über Fensterregeln fest. So bleibt das Skript frei von Geometrie,
           und die Lage lässt sich ändern, ohne ein Skript anzufassen.
Ablauf:    1. Grundregel auf die Klasse: schwebend, angepinnt, Größe, Position oben rechts.
           2. Feinere Regel auf Klasse + Titel überschreibt einzelne Werte (kleinere Kachel).
           3. Eigene Klasse für Fenster an derselben Stelle, die das Skript NICHT schließen soll.
           4. Sonderregel für Blitz-Fenster: ohne Animation, ohne Fokus.
Herkunft:  eigenes Projekt (privat): hypr/tile-rules.lua, README.md
Braucht:   Hyprland >= 0.56 mit Lua-Konfiguration (die globale Tabelle `hl` stellt Hyprland).
Starten:   In ~/.config/hypr/hyprland.lua einfügen oder dort per
           dofile(os.getenv("HOME") .. "/.config/hypr/kachel-umschalten-hyprctl.lua") laden.
Geprüft:   teilweise, am 2026-11-16: Syntax und Ablauf mit Lua 5.4 (Python-Paket lupa) gegen eine
           nachgebaute `hl`-Tabelle, die die Regeln nur einsammelt. Nicht in echtem Hyprland
           geprüft; ob Hyprland die Felder so annimmt, zeigt erst `hyprctl reload`.
]]

-- Grundregel für alle Kacheln. `match` nimmt Regex; ^...$ setzen, sonst trifft "tile" auch
-- die Klasse "tile-timer" weiter unten.
hl.window_rule({
    name  = "tile",
    match = { class = "^tile$" },
    float = true,
    pin   = true,                 -- auf jeder Arbeitsfläche sichtbar, wandert beim Wechsel mit
    size  = { 520, 480 },
    -- Ausdrücke statt fester Zahlen: rechter Rand minus Fensterbreite minus 16 px Abstand,
    -- 48 px von oben (unter der Leiste). Stimmt damit auf jedem Monitor und für jede Größe.
    move  = "monitor_w-window_w-16 48",
})

-- Spätere Regeln mit engerem `match` überschreiben nur, was sie nennen: Diese Kachel ist
-- flacher, Lage und Rest kommen aus der Grundregel. Der Titel ist der, den das Skript mit
-- `--title` setzt.
hl.window_rule({
    name  = "tile-vol",
    match = { class = "^tile$", title = "^VOL$" },
    size  = { 520, 300 },
})

-- Gleiche Stelle, aber eigene Klasse: Das Umschalt-Skript sucht nur Klasse "tile" und lässt
-- dieses Fenster deshalb stehen, wenn jemand eine Kachel öffnet oder schließt.
hl.window_rule({
    name  = "tile-timer",
    match = { class = "^tile-timer$" },
    float = true,
    pin   = true,
    size  = { 520, 240 },
    move  = "monitor_w-window_w-16 48",
})

-- Kurzes Aufblitzen (z. B. "Timer abgelaufen"): Ohne no_anim wäre das Fenster wieder weg,
-- bevor die Einblend-Animation fertig ist; ohne no_initial_focus risse es den Tastaturfokus
-- aus dem Fenster, in dem man gerade tippt.
hl.window_rule({
    name  = "flash",
    match = { class = "^python3$", title = "^flash$" },
    no_anim          = true,
    no_initial_focus = true,
})
