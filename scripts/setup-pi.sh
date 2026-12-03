#!/usr/bin/env bash
# Richtet den Trainingsrahmen auf einem frisch geflashten Raspberry Pi OS Lite (64-bit, Bookworm oder neuer)
# komplett ein: Pakete, Node, WLAN-Land, Display (Waveshare 7" DSI), Rechte, ruhiger Boot, Dienste. Kann gefahrlos mehrfach laufen.
# Aufgebaut wie deploy/setup-pi.sh der Slotmaschine.
#
# Ablauf auf der neuen SD-Karte (im Pi Imager User „admin“ und Hostname „rahmen“ anlegen, SSH an):
#   sudo apt install -y git
#   git clone https://github.com/LetsGhost/Trainingsrahmen.git ~/trainingsrahmen
#   cd ~/trainingsrahmen && ./scripts/setup-pi.sh
#   ./scripts/demo.sh on      # optional: erst ohne Einrichtung vorführen
#   sudo reboot
# Nach dem Neustart öffnet der Pi ohne Einrichtung den Hotspot „Rahmen-XXXX“ (QR-Code am Display).
# Das Heim-WLAN aus dem Pi Imager ist dann weg, bis die Einrichtung am Handy durch ist.

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="$(id -un)"
NODE_MIN=18
WIFI_COUNTRY="${FRAME_WIFI_COUNTRY:-DE}"
# Ohne Zeitzone läuft der Pi auf UTC: Wochenplan, Nachtruhe und Auto-Dunkel lägen eine bis zwei Stunden daneben.
TIMEZONE="${FRAME_TZ:-Europe/Berlin}"
# Overlay für das Waveshare 7" DSI (800 × 480); „none“ lässt config.txt in Ruhe.
DSI_OVERLAY="${FRAME_DSI_OVERLAY:-vc4-kms-dsi-7inch}"

step() { echo; echo "==> $*"; }

if [ "$(id -u)" -eq 0 ]; then
  echo "Bitte als normaler User (z. B. admin) ohne sudo starten – das Skript fragt selbst nach sudo." >&2
  exit 1
fi
if [ "$APP_USER" != "admin" ] || [ "$DIR" != "/home/admin/trainingsrahmen" ]; then
  echo "Hinweis: Gedacht ist User „admin“ mit Repo unter /home/admin/trainingsrahmen." >&2
  echo "         Gefunden: User „$APP_USER“, Repo unter $DIR. Die Dienste werden dafür eingerichtet." >&2
fi

step "Pakete installieren"
sudo apt-get update
sudo apt-get install -y \
  git curl \
  nodejs \
  cage chromium wlr-randr \
  network-manager dnsmasq-base hostapd \
  gpiod i2c-tools libinput-tools python3 \
  avahi-daemon \
  fonts-dejavu-core

step "Node prüfen (mindestens $NODE_MIN)"
node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$node_major" -lt "$NODE_MIN" ]; then
  echo "Node $(node -v) ist zu alt, gebraucht wird $NODE_MIN oder neuer." >&2
  exit 1
fi
echo "Node $(node -v)"

step "WLAN: NetworkManager und Land ($WIFI_COUNTRY)"
if ! systemctl is-active --quiet NetworkManager; then
  echo "NetworkManager läuft nicht. Ab Pi OS Bookworm ist er Standard – älteres Image?" >&2
  exit 1
fi
# Ohne gesetztes Land bleibt das WLAN auf Pi OS per rfkill gesperrt, dann gibt es keinen Hotspot.
if [ -z "$(sudo raspi-config nonint get_wifi_country 2>/dev/null || true)" ]; then
  sudo raspi-config nonint do_wifi_country "$WIFI_COUNTRY"
fi
sudo rfkill unblock wifi || true
sudo timedatectl set-timezone "$TIMEZONE"
echo "Zeitzone $TIMEZONE"

step "Display (DSI) und I2C für den Touch"
CONFIG=/boot/firmware/config.txt
[ -f "$CONFIG" ] || CONFIG=/boot/config.txt
[ -f "$CONFIG.orig" ] || sudo cp "$CONFIG" "$CONFIG.orig"
sudo raspi-config nonint do_i2c 0
if [ "$DSI_OVERLAY" = "none" ]; then
  echo "config.txt bleibt unverändert (FRAME_DSI_OVERLAY=none)."
elif grep -qE '^dtoverlay=vc4-kms-dsi-' "$CONFIG"; then
  echo "DSI-Overlay ist schon eingetragen: $(grep -E '^dtoverlay=vc4-kms-dsi-' "$CONFIG")"
else
  # Unter [all] anhängen, damit ein [pi4]- oder [cm4]-Abschnitt davor es nicht auf andere Modelle beschränkt.
  printf '\n[all]\n# Trainingsrahmen: Waveshare 7" DSI, 800 x 480\ndtoverlay=%s\n' "$DSI_OVERLAY" | sudo tee -a "$CONFIG" >/dev/null
  echo "dtoverlay=$DSI_OVERLAY eingetragen (gilt nach dem Neustart)."
fi

step "Serielle Schnittstelle für den Radar (UART an GPIO 14/15)"
# Darüber stellt der Daemon den LD2410C ein (scripts/ld2410-bridge.py). Login-Konsole runter von der UART, UART an.
# Bluetooth des Pi aus, damit die genaue PL011-UART an GPIO 14/15 liegt: Die Mini-UART hängt am GPU-Takt
# und trifft 256000 Baud nicht sicher.
sudo raspi-config nonint do_serial_cons 1 || echo "WARNUNG: serielle Konsole nicht abgeschaltet (raspi-config zu alt?)." >&2
sudo raspi-config nonint do_serial_hw 0 || echo "WARNUNG: UART nicht eingeschaltet (raspi-config zu alt?)." >&2
if grep -qE '^dtoverlay=disable-bt' "$CONFIG"; then
  echo "disable-bt ist schon eingetragen."
else
  printf '\n[all]\n# Trainingsrahmen: PL011-UART für den Radar statt Bluetooth\ndtoverlay=disable-bt\n' | sudo tee -a "$CONFIG" >/dev/null
  echo "dtoverlay=disable-bt eingetragen (gilt nach dem Neustart)."
fi
sudo systemctl disable --now hciuart.service 2>/dev/null || true

step "Hostname"
if [ "$(hostname)" = "raspberrypi" ]; then
  sudo raspi-config nonint do_hostname rahmen
  echo "Hostname auf „rahmen“ gesetzt (gilt nach dem Neustart, erreichbar als rahmen.local)."
else
  echo "Bleibt „$(hostname)“ (erreichbar als $(hostname).local)."
fi

step "Gruppen für GPIO, UART, Display, Touch, Netzwerk, Journal (Logs im Admin)"
for group in gpio dialout i2c video render input netdev systemd-journal; do
  if getent group "$group" >/dev/null; then
    sudo usermod -aG "$group" "$APP_USER"
  fi
done

step "Ruhiger Boot mit Boot-Bildschirm"
# Kernel-Meldungen von tty1 weg (Kiosk startet dort sauber), Plymouth-Splash statt Regenbogen.
"$DIR/scripts/setup-bootscreen.sh"

step "Daten-Ordner"
mkdir -p "$DIR/data"

step "Dienste installieren"
"$DIR/scripts/install-services.sh" --no-start

step "Selbsttest"
for f in "$DIR"/daemon/*.js "$DIR"/daemon/system/*.js; do
  node --check "$f"
done
echo "Daemon-Code lässt sich laden."
if chromium --headless=new --disable-gpu --user-data-dir="$(mktemp -d)" --dump-dom about:blank >/dev/null 2>&1; then
  echo "Chromium startet."
else
  echo "WARNUNG: Chromium startet nicht – SD-Karte/Installation prüfen." >&2
fi
[ -e /dev/serial0 ] && echo "UART da (/dev/serial0 → $(readlink /dev/serial0))." || echo "Hinweis: /dev/serial0 gibt es erst nach dem Neustart." >&2
command -v gpiomon >/dev/null && echo "gpiomon da ($(gpiomon --version | head -1))." || echo "WARNUNG: gpiomon fehlt, PIR geht nicht." >&2
broken="$(sudo dpkg --verify 2>/dev/null | grep -v ' c /' || true)"
if [ -n "$broken" ]; then
  echo "WARNUNG: Beschädigte Paketdateien:" >&2
  echo "$broken" >&2
else
  echo "Alle Paketdateien in Ordnung."
fi

echo
echo "Fertig. Optional erst vorführen: ./scripts/demo.sh on"
echo "Dann neu starten: sudo reboot"
echo "Logs: journalctl -u trainingsrahmen -f   und   journalctl -t trainingsrahmen-kiosk -f"
