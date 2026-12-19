--[[
Hyprland-Lua: Tastenkürzel je nach aktivem Fenster an eine App weiterreichen (Datei als Kanal)

Wozu:      Eine App zeigt in EINEM Fenster mehrere eigene "Fenster" (Panes) und soll sich mit
           denselben Tasten bedienen lassen wie der Fenstermanager: Super+H fokussiert links,
           egal ob links ein echtes Fenster oder eine Pane der App liegt. Hyprland fängt
           Super-Tasten aber global ab, die App sieht sie nie.
Ablauf:    1. Jede betroffene Taste wird neu gebunden (erst unbind, dann bind auf eine Funktion).
           2. Die Funktion fragt das aktive Fenster ab. Gehört es der App, wird der Befehl als
              Textzeile an eine Datei angehängt; sonst läuft der bisherige Dispatcher.
           3. Die App liest die Datei mit (siehe hyprland-tasten-an-app-weiterreichen.js) und
              führt den Befehl in ihrem eigenen Layout aus.
Herkunft:  eigenes Projekt (privat): agent-tile/hypr/agents.lua
Braucht:   Hyprland >= 0.56 mit Lua-Konfiguration (globale Tabelle `hl`).
Starten:   Am ENDE von ~/.config/hypr/hyprland.lua laden (nach den normalen Tastenbelegungen):
           dofile(os.getenv("HOME") .. "/.config/hypr/hyprland-tasten-an-app-weiterreichen.lua")
Geprüft:   teilweise, am 2026-11-16: mit Lua 5.4 (Python-Paket lupa) gegen eine nachgebaute
           `hl`-Tabelle ausgeführt (Taste bei aktivem App-Fenster schreibt die Zeile, sonst
           läuft der Dispatcher). Nicht in echtem Hyprland geprüft.
]]

local APP_CLASS = "my-app"
local command_file = os.getenv("HOME") .. "/.cache/my-app/wm"
local mod = "SUPER"

-- Die App lebt auf einem Special-Workspace (Scratchpad) und wird mit einer Taste ein- und
-- ausgeblendet. "silent": Das Fenster wird beim Start dorthin gelegt, ohne dass Hyprland
-- hinspringt; sonst klappte der Scratchpad bei jedem App-Start von selbst auf.
hl.window_rule({
    name      = "my-app",
    match     = { class = "^" .. APP_CLASS .. "$" },
    workspace = "special:apps silent",
})
hl.bind(mod .. " + A", function ()
    hl.dispatch(hl.dsp.workspace.toggle_special("apps"))
end)

-- Falls das App-Fenster halbtransparent ist: Blur lässt sich nur global einschalten, wirkt
-- aber ohnehin nur auf Fenster, die wirklich durchsichtig sind.
hl.config({ decoration = { blur = { enabled = true } } })

local function app_active()
    local window = hl.get_active_window()
    return window ~= nil and window.class == APP_CLASS
end

-- Normale Datei im Anhängemodus, KEINE FIFO: Schreiben in eine FIFO ohne Leser blockiert,
-- und diese Funktion läuft im Fenstermanager. Hinge sie, stünde der ganze Desktop. Anhängen
-- an eine Datei kehrt immer sofort zurück; ist die App nicht da, liest eben niemand mit.
-- Preis: Die Datei wächst. Die App fängt beim Start am Dateiende an und darf sie dabei leeren.
local function send_to_app(command)
    local file = io.open(command_file, "a")   -- Ordner muss existieren (legt die App an)
    if file then
        file:write(command .. "\n")
        file:close()
    end
end

-- Taste neu belegen: in der App `command`, sonst wie bisher. `normal` ist entweder ein
-- Dispatcher-Wert (hl.dsp....) oder eine eigene Lua-Funktion.
local function shared_bind(keys, command, normal, opts)
    hl.unbind(keys)                           -- sonst feuern alte UND neue Belegung
    hl.bind(keys, function ()
        if app_active() then
            send_to_app(command)
        elseif type(normal) == "function" then
            normal()
        else
            hl.dispatch(normal)
        end
    end, opts)
end

-- ACHTUNG, doppelte Buchführung: Die Tasten und ihr normales Verhalten stehen hier ein zweites
-- Mal (das erste Mal in hyprland.lua). Wer dort eine Taste ändert, muss sie hier nachziehen,
-- sonst gilt außerhalb der App plötzlich wieder die alte Belegung von hier.
for _, row in ipairs({ { "left", "H" }, { "down", "J" }, { "up", "K" }, { "right", "L" } }) do
    local direction = row[1]
    for _, key in ipairs(row) do              -- Pfeiltaste und Vim-Taste gleich belegen
        shared_bind(mod .. " + " .. key, "focus " .. direction, hl.dsp.focus({ direction = direction }))
        shared_bind(mod .. " + SHIFT + " .. key, "move " .. direction,
            hl.dsp.window.move({ direction = direction }))
    end
end

-- Die Befehle heißen wie die Hyprland-Dispatcher: Dann muss man sich nur eine Sprache merken.
shared_bind(mod .. " + CTRL + L", "resize 40 0",
    hl.dsp.window.resize({ x = 40, y = 0, relative = true }), { repeating = true })
shared_bind(mod .. " + CTRL + H", "resize -40 0",
    hl.dsp.window.resize({ x = -40, y = 0, relative = true }), { repeating = true })
shared_bind(mod .. " + CTRL + Return", "swapwithmaster", hl.dsp.layout("swapwithmaster master"))
shared_bind(mod .. " + period", "cyclenext", hl.dsp.layout("cyclenext"))
shared_bind(mod .. " + R", "orientationnext", hl.dsp.layout("orientationnext"))
shared_bind(mod .. " + F4", "close", hl.dsp.window.close())
-- Nur in der App belegt: außerhalb tut die Taste nichts.
shared_bind(mod .. " + SHIFT + F4", "quit", function () end)
