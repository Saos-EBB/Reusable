--[[
Cron-Sperre in Redis: Freigabe nur durch den Besitzer (Lua-Skript für EVAL)

Wozu:      Nach einem geplanten Job soll die Sperre entweder gelöscht oder bis kurz vor den nächsten
           Termin verlängert werden, aber NUR, wenn sie noch diesem Lauf gehört. Dauerte der Lauf länger
           als die Obergrenze der Sperre, ist sie abgelaufen und gehört vielleicht schon einer anderen
           Instanz; deren Sperre darf dieser Lauf nicht anfassen.
           "Prüfen, dann ändern" als zwei Befehle (GET, dann DEL) hätte genau dazwischen eine Lücke.
           Redis führt ein Skript ohne Unterbrechung aus, darum liegt beides hier zusammen.
Ablauf:    1. GET KEYS[1] mit dem eigenen Token ARGV[1] vergleichen.
           2. Gleich und Restzeit ARGV[2] > 0: Ablaufzeit auf die Restzeit setzen (Sperre bleibt als
              "dieser Termin ist erledigt" stehen).
           3. Gleich und Restzeit 0: Schlüssel löschen.
           4. Ungleich oder nicht vorhanden: nichts tun, 0 zurückgeben.
Herkunft:  YourBrand: backend/src/common/redis/cron-lock.service.ts (Konstante RELEASE)
Braucht:   Redis ab 2.6 (EVAL). Aufrufer und Sperren-Logik: cron-lock-redis-mehrere-instanzen.ts
           ACHTUNG: Das Skript steht auch als String RELEASE in der .ts und MUSS dort identisch bleiben.
Starten:   redis-cli SET cron:demo my-token PX 600000 NX
           redis-cli --eval cron-lock-redis-mehrere-instanzen.lua cron:demo , my-token 5000
           (Komma mit Leerzeichen davor und danach trennt Schlüssel von Argumenten)
Geprüft:   ja, am 2026-11-15 mit redis-cli --eval gegen redis-server 7 (eigener Token: verlängert bzw. gelöscht;
           fremder Token: unverändert, Rückgabe 0)

KEYS[1]  Schlüssel der Sperre, z. B. "cron:close-expired"
ARGV[1]  Token dieses Laufs (zufällig, beim Setzen der Sperre als Wert gespeichert)
ARGV[2]  Millisekunden, die die Sperre nach dem Lauf noch stehen bleiben soll (0 = sofort freigeben)
Rückgabe 1 = verlängert oder gelöscht, 0 = Sperre gehört (nicht mehr) diesem Lauf
]]

if redis.call('get', KEYS[1]) == ARGV[1] then
  -- ARGV sind immer Strings, darum tonumber. '0' wäre als String in Lua "wahr".
  if tonumber(ARGV[2]) > 0 then
    return redis.call('pexpire', KEYS[1], ARGV[2])
  end
  return redis.call('del', KEYS[1])
end
return 0
