# Testplan Pi – Auswege ohne Entwickler

Ziel: Nachweisen, dass ein Nutzer ohne SSH an keiner Stelle feststeckt. Geprüft werden die Fixes aus der Edge-Case-Runde vom 03.12.2026: Ausweg in jedem Einrichtungsschritt, Rettung bei Absturzschleife, Notfall-Seite, Lebenszeichen des Displays, `config.json.bak`, verständliche Fehlermeldungen. Die Unit-Tests (`npm test`) decken die Logik ab; dieser Plan prüft, was nur auf dem Pi 3B+ mit echtem Touch, Handy, NetworkManager und systemd geht.

Hilfsmittel wie in `TESTPLAN-PI.md`: `ssh admin@rahmen.local`, `journalctl -u trainingsrahmen -f` (auch `-u trainingsrahmen-kiosk`, `-u trainingsrahmen-rescue`, `-u trainingsrahmen-update`), `./scripts/pi-check.sh`.

Jeden Punkt abhaken; was scheitert, mit Log-Auszug notieren. **Vorher** die Units neu installieren: `./scripts/install-services.sh` (neue Rettungs-Unit, StartLimit/OnFailure, Watchdog, journald-Grenze, polkit-Regel), danach einmal neu starten (Watchdog wirkt erst nach Reboot).

## 0. Aufspielen und Grundzustand

- [ ] `systemd-analyze verify /etc/systemd/system/trainingsrahmen*.service` ohne Fehler (besonders `$$` und Anführungszeichen in `trainingsrahmen-rescue.service`).
- [ ] `systemctl show trainingsrahmen -p StartLimitBurst -p OnFailure` → `5` und `trainingsrahmen-rescue.service`; dasselbe für `trainingsrahmen-kiosk`.
- [ ] `ls /dev/watchdog` vorhanden; `systemctl show -p RuntimeWatchdogUSec` → 15 s. Fehlt `/dev/watchdog`: `dtparam=watchdog=on` in `config.txt` nachziehen.
- [ ] `journalctl --disk-usage` bleibt unter 50 MB (`/etc/systemd/journald.conf.d/trainingsrahmen.conf` vorhanden).
- [ ] `timedatectl` zeigt `Europe/Berlin` (nach `setup-pi.sh`).
- [ ] Nach dem ersten sichtbaren Display: `git rev-parse refs/rahmen/good` = `HEAD`.

## 1. Einrichtung: Ausweg in jedem Schritt

Werkseinstellung über Admin → Neustart; Rahmen steht in Schritt 1.

- [ ] Schritt 1 zeigt Hotspot-Name, Passwort, QR und „Öffnet sich nichts? Im Browser 10.42.0.1/setup öffnen.“
- [ ] Unten die Halten-Knöpfe „Neu starten“ und „Werkseinstellung“; kurz tippen tut nichts, 2 s halten löst aus. Passen auf 800×480 neben QR und Titel.
- [ ] Android mit „Privates DNS“ strikt: Portal öffnet sich nicht von selbst → Adresse aus Schritt 1 im Browser → Portal erscheint, Display springt auf Schritt 2.
- [ ] Daemon neu starten (`sudo systemctl restart trainingsrahmen`) während Schritt 1: Hotspot-Passwort bleibt gleich, Handy verbindet sich ohne „Netzwerk ignorieren“.
- [ ] Im Portal gibt es keinen Knopf „Neu suchen“ mehr; „Nicht in der Liste? Namen eintippen …“ öffnet die Eingabe.
- [ ] WLAN-Passwort mit 7 Zeichen: Portal meldet sofort „8 bis 63 Zeichen“, Hotspot bleibt an.
- [ ] Falsches Passwort: Display zeigt den Fehler; nach Rückkehr ins Portal steht er dort als „Letzter Versuch: …“.
- [ ] Verbinden dauert bis zu 2 Minuten; Text „Das kann bis zu 2 Minuten dauern.“ passt zur gemessenen Zeit (notieren: ___ s).
- [ ] Verstecktes WLAN (Router auf „SSID verbergen“): über „Namen eintippen“ verbinden klappt.
- [ ] Sichtbares WLAN von Hand eingetippt (wird als versteckt angelegt): verbindet trotzdem.
- [ ] Router auf „nur WPA3“: Meldung nennt „Heim-WLAN mit WPA2-Passwort“ (Verbinden scheitert erwartungsgemäß).
- [ ] Schritt 3 (Admin): Halten-Knopf „WLAN ändern“ führt zurück in den Hotspot. Danach erscheint „Altes WLAN“; halten → verbindet wieder mit dem vorherigen WLAN, ohne Eintippen.
- [ ] Schritt 3, Handy im Gäste-WLAN (Admin nicht erreichbar): über „WLAN ändern“ heraus, kein Feststecken.
- [ ] „Werkseinstellung“ halten in einem Einrichtungsschritt: Rahmen startet in Schritt 1 neu, `nmcli connection show` enthält kein `preconfigured` mehr.

## 2. Hotspot startet nicht

- [ ] WLAN per `sudo rfkill block wifi` sperren, Werkseinstellung: Display zeigt „Das WLAN des Rahmens startet nicht. Neuer Versuch alle 30 s.“ mit Knopf „Neu starten“ (kein leerer Wochenplan).
- [ ] `sudo rfkill unblock wifi`: binnen 30 s erscheint der Hotspot.

## 3. Alltag: WLAN weg, Router gewechselt

- [ ] Router-Passwort ändern: Fußzeile und Einstellungen → Status zeigen den Grund (z. B. „WLAN-Passwort falsch“) statt nur „Offline“, dazu den Hinweis „WLAN ändern“ halten.
- [ ] Router aus: „Kein Internet“ bzw. „nicht gefunden“, nach Router an verbindet der Rahmen von selbst.
- [ ] Einstellungen → Status zeigt die Admin-Adresse mit IP (nicht nur `rahmen.local`); Adresse am Handy ohne mDNS öffnen klappt.
- [ ] Einstellungen → System: „Werkseinstellung“ halten funktioniert auch in READY.

## 4. Display im Standby (offene Frage aus der Review)

Prüft, ob das Lebenszeichen des Displays bei abgeschaltetem Ausgang weiterläuft. Scheitert das, startet der Kiosk im Standby neu und das Display könnte nachts angehen.

- [ ] Fristen kurz stellen (Slideshow 1 min, Aus 2 min), warten bis AUS.
- [ ] 15 min im AUS lassen; parallel `watch -n5 'curl -s localhost:8080/health'`: `"display":true` bleibt durchgehend.
- [ ] `journalctl -u trainingsrahmen-kiosk --since "-20 min"`: kein „Display … weg – Neustart“.
- [ ] Das Panel bleibt die ganze Zeit dunkel.
- [ ] Touch weckt danach sofort.
- [ ] Wenn `display` im AUS auf `false` fällt: als Fehler notieren. Fix: `/health` meldet das Display im Zustand AUS als da.

## 5. Eingefrorene Seite

- [ ] DevTools (`chrome://inspect`) → Konsole: `while(true){}`. Binnen ~2 min startet `kiosk.sh` Chromium neu (Log: Display weg), danach normales Display.
- [ ] `curl -s localhost:8080/health` vor dem Einfrieren `"display":true`, währenddessen nach ~60 s `false`.

## 6. Daemon tot → Notfall-Seite und Rettung

Vorher Stand merken: `git rev-parse HEAD`.

- [ ] Kaputten Code simulieren: `echo 'syntax error(' >> daemon/server.js`, `sudo systemctl restart trainingsrahmen`.
- [ ] Nach ~60 s zeigt das Display die Notfall-Seite („Der Rahmen startet gerade nicht.“), lesbar auf 800×480.
- [ ] `journalctl -u trainingsrahmen-rescue`: Rettung lief; `git status` sauber, `HEAD` = `refs/rahmen/good`.
- [ ] Daemon läuft wieder, Kiosk wechselt ohne Hand von der Notfall-Seite zum echten Display.
- [ ] Absturzschleife: nach 5 Starts in 2 min ist die Unit `failed`, OnFailure startet die Rettung (`systemctl list-units --failed` danach leer).
- [ ] Liegengebliebene Sperre: `touch .git/index.lock`, Zeitstempel 10 min zurück (`touch -d '-10 min' .git/index.lock`), Rettung starten (`systemctl start trainingsrahmen-rescue`) → Sperre weg.
- [ ] Kaputter Index: `rm .git/index` (Kopie vorher!), Rettung starten → Repo wieder sauber.
- [ ] Ohne `refs/rahmen/good` (`git update-ref -d refs/rahmen/good`): Rettung beendet sich ohne Schaden. Danach Ref wieder setzen.

## 7. Updates

- [ ] Update über Admin: `install-services.sh --no-start` läuft im Update-Dienst (sudo ohne Passwort, `node` im PATH der Unit), Log ohne „Units nicht aktualisiert“.
- [ ] Nach erfolgreichem Update: `refs/rahmen/good` = neuer `HEAD`.
- [ ] Gutes Update, während der Kiosk gerade im Backoff steht: kein Rollback (Wartezeit jetzt 90 s).
- [ ] Strom während des Updates ziehen: nach dem Boot zeigt der Admin „Update durch Neustart abgebrochen“ statt eines hängenden Update-Screens; nächstes Update klappt.

## 8. Strom weg beim Speichern

- [ ] `data/config.json.bak` existiert nach einer Änderung im Admin.
- [ ] `echo '{kaputt' > data/config.json`, Daemon neu starten: Rahmen läuft mit allen Zugängen weiter (aus `.bak`), Log „config.json unlesbar“.
- [ ] `rm data/config.json` (`.bak` bleibt): Rahmen startet in die Einrichtung (gewollt, keine alten Daten).

## 9. Hardware

- [ ] Admin → System zeigt „Stromversorgung: OK“; mit schwachem Netzteil/langem Kabel „Zu schwach – Original-Netzteil verwenden“. Pfad `get_throttled` existiert auf dem 3B+.
- [ ] Admin „Display aufwecken“ schaltet ein Display im AUS an.
- [ ] Admin „Radar ignorieren“ an (oder am Rahmen Einstellungen · Sensor, Schalter auf „Aus“): Display geht trotz Person vor dem Rahmen aus, Touch weckt; beide Schalter zeigen denselben Stand, die Nachtruhe bleibt unverändert. Schalter wieder an → wer davor steht, weckt das Display.
- [ ] Neustart in der Nachtruhe: Display bleibt nach dem Boot aus, Touch weckt.
- [ ] Watchdog (nur wenn gewollt, Rahmen startet hart neu): `echo c | sudo tee /proc/sysrq-trigger` → Neustart binnen ~15 s.

## 10. Konten und Meldungen

- [ ] Garmin-Key ohne HRV-fähige Uhr: Key lässt sich speichern, Erholung ohne HRV erscheint.
- [ ] Abgelaufener/widerrufener Garmin-Key: Fußzeile „Garmin: Key abgelehnt oder abgelaufen – … neuen Personal-API-Key anlegen …“ mit Warn-Symbol (nicht WLAN-Symbol).
- [ ] Garmin-Key wechseln: HRV-Verlauf zeigt keine Werte des alten Kontos.
- [ ] AthletePT-Konto ohne Plan: Speichern klappt, Woche leer, kein Fehler. (Notieren: antwortet `/me/plan` mit `{plan:null}` oder 404? ___)
- [ ] Falsche Server-URL (liefert HTML): „Sport-Analytics: … Adresse im Admin-Bereich prüfen“.
- [ ] Sport-Analytics-URL leeren und speichern: Quelle entfernt, kein Dauerfehler in der Fußzeile. Nur AthletePT eingerichtet: Trainingsplan zeigt nicht „FEHLT“.
- [ ] Internet über Sonntag→Montag aus: am Montag erscheint nicht der Plan der Vorwoche; Fußzeile „Stand“ mit Wochentag und Datum.
- [ ] Wetter von gestern wird nach Mitternacht nicht als heute gezeigt; das Display lädt um 0 Uhr neu.
- [ ] Lange Fehlermeldungen in der Fußzeile: höchstens 2 Zeilen, Layout bleibt heil (Modern und Sport).
