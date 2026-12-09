// Einstellungen am Rahmen (Einstellungen.dc.html): Tipp auf das Sync-Symbol im Wochenplan öffnet sie.
// Links die Tabs Status · Anzeige · Anpassen · System, rechts der Inhalt. Gefährliches (WLAN ändern, Neustart, Aus) braucht 2 s Halten.
import { hhmm, esc, since } from "./util.js";

export const TABS = [["status", "STATUS"], ["display", "ANZEIGE"], ["sensor", "SENSOR"], ["customize", "ANPASSEN"], ["system", "SYSTEM"]];
// Radar-Reichweite in Toren zu 0,75 m (wie daemon/system/ld2410.js).
export const MIN_GATES = 1, MAX_GATES = 8;
const meters = gates => `${(gates * 0.75).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 2 })} m`;
const SOURCES = [["plan", "Sport-Analytics"], ["athletept", "AthletePT"], ["garmin", "Garmin"], ["weather", "Wetter"]];
// Raster der Stepper; Grenzen wie im Admin (Slideshow 1–120, Display aus danach bis 600).
const STEPS = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 600];
const SLIDESHOW_MAX = 120, OFF_MAX = 600;
export const stepUp = v => STEPS.find(s => s > v);
export const stepDown = v => [...STEPS].reverse().find(s => s < v);

const time = ms => since(new Date(ms));
// Dev-Presets haben Bruchteile von Minuten.
const minutes = v => (v < 1 ? `${Math.round(v * 60)} s` : `${v} min`);

// signal in dBm → 0–4 Balken
export const bars = dbm => (dbm == null ? 0 : [-85, -75, -65, -55].filter(t => dbm >= t).length);

export function hold(action, label, { big = false, warn = false } = {}) {
  return `
    <button type="button" class="st-hold${big ? " big" : ""}${warn ? " warn" : ""}" data-hold="${action}">
      <span class="st-hold-fill"></span>
      <span class="st-hold-label">${label}</span>
      <span class="st-hold-hint">2 s halten</span><span class="st-hold-hint on">gedrückt halten</span>
    </button>`;
}

function sourceRow([key, name], src, offline) {
  let mark = "", value;
  if (!src?.configured) [mark, value] = [" dim", "nicht eingerichtet · im Admin"];
  else if (src.running) [mark, value] = [" pending", "lädt …"];
  else if (offline) [mark, value] = [" pending", src.at ? `Stand ${time(src.at)}` : "noch kein Stand"];
  else if (src.error) [mark, value] = [" error", `${src.error.message}${src.at ? ` · Stand ${time(src.at)}` : ""}`];
  else value = src.at ? time(src.at) : "noch kein Stand";
  return `<div class="st-src${mark}"><span class="st-dot"></span><span class="st-src-name">${name}</span><span class="st-src-value">${esc(value)}</span></div>`;
}

function renderStatus({ daemon, sync, syncing }) {
  const offline = daemon?.setup === "OFFLINE";
  const sys = daemon?.system ?? {};
  const n = offline ? 0 : bars(sys.signal);
  const wifi = offline
    ? `<div class="st-wifi-name warn">${sys.wifi ? "Kein Internet" : "Nicht verbunden"}</div>
       <div class="st-wifi-sub">${esc(sys.wifi || daemon.error?.message || "WLAN getrennt")} · neuer Versuch alle 30 s</div>
       <div class="st-wifi-sub">Neues WLAN? „WLAN ändern“ halten</div>`
    : `<div class="st-wifi-name">${esc(sys.wifi ?? "–")}</div>
       <div class="st-wifi-sub">${esc(daemon?.adminUrl?.replace(/^https?:\/\//, "") ?? "rahmen.local/admin")}</div>`;

  const sources = sync?.sources ?? {};
  const configured = SOURCES.map(([k]) => sources[k]).filter(s => s?.configured);
  const errors = configured.filter(s => s.error && !s.running).length;
  const running = configured.filter(s => s.running).length;
  const last = Math.max(0, ...configured.map(s => s.at ?? 0));
  const note = offline ? `<div class="st-note">LETZTER STAND</div>` : errors ? `<div class="st-note warn">${errors} FEHLER</div>` : "";

  let button;
  if (offline) button = `<button type="button" class="st-sync off" disabled><span>Jetzt synchronisieren</span><span>nur mit WLAN</span></button>`;
  else if (syncing || running) {
    button = `<button type="button" class="st-sync busy" disabled><span>Synchronisiere …</span><span>${configured.length - running} von ${configured.length} Quellen</span></button>`;
  } else button = `<button type="button" class="st-sync" data-action="sync"><span>Jetzt synchronisieren</span><span>${last ? `zuletzt ${time(last)}` : ""}</span></button>`;

  return `
    <div class="st-kicker st-modern">WLAN</div>
    <div class="st-wifi">
      <div class="st-wifi-left">
        <span class="st-bars" role="img" aria-label="Signal ${n} von 4">${[1, 2, 3, 4].map(i => `<span${i <= n ? ' class="on"' : ""}></span>`).join("")}</span>
        <div class="st-wifi-text">${wifi}</div>
      </div>
      ${hold("wifi-reset", "WLAN ändern")}
    </div>
    <div class="st-rule"></div>
    <div class="st-card">
      <div class="st-kicker-row"><div class="st-kicker">DATENQUELLEN</div>${note}</div>
      <div class="st-sources">${SOURCES.map(s => sourceRow(s, sources[s[0]], offline)).join("")}</div>
    </div>
    <div class="st-grow"></div>
    ${button}`;
}

function segment(key, value, options) {
  return `<div class="st-seg">${options.map(([v, label]) =>
    `<button type="button" aria-pressed="${v === value}" data-set="${key}" data-value="${v}">${label}</button>`).join("")}</div>`;
}

const stepButtons = (key, text, canDown, canUp) => `
      <div class="st-stepper">
        <button type="button" aria-label="Weniger" data-step="${key}" data-dir="-1"${canDown ? "" : " disabled"}>−</button>
        <div class="st-step-value">${text}</div>
        <button type="button" aria-label="Mehr" data-step="${key}" data-dir="1"${canUp ? "" : " disabled"}>+</button>
      </div>`;

function stepper(label, sub, buttons) {
  return `
    <div class="st-step-row">
      <div><div class="st-step-label">${label}</div><div class="st-step-sub">${sub}</div></div>
      ${buttons}
    </div>`;
}

// Auto-Dunkel in vollen Stunden: abends ab, morgens bis. Die Bereiche überlappen nie.
export const DARK_FROM = [16, 17, 18, 19, 20, 21, 22, 23], DARK_TO = [4, 5, 6, 7, 8, 9, 10];
const pad = h => String(h).padStart(2, "0");

function renderDisplay({ settings, deadlines }) {
  const { slideshowAfterMin: slide, offAfterMin: off } = deadlines;
  const { darkFrom: dFrom = 22, darkTo: dTo = 6 } = settings;
  const fi = DARK_FROM.indexOf(dFrom), ti = DARK_TO.indexOf(dTo);
  return `
    <div class="st-card">
      <div class="st-kicker">HELLIGKEIT</div>
      ${segment("brightness", settings.brightness ?? "high", [["low", "Niedrig"], ["mid", "Mittel"], ["high", "Hoch"]])}
      <div class="st-kicker gap">THEME</div>
      ${segment("theme", settings.theme, [["auto", `Auto <span>${pad(dFrom)}–${pad(dTo)}</span>`], ["light", "Hell"], ["dark", "Dunkel"]])}
      ${settings.theme === "auto" ? stepper("Dunkel", "von – bis", `<div class="st-steppers">
        ${stepButtons("darkFrom", clock(dFrom), fi > 0, fi < DARK_FROM.length - 1)}
        ${stepButtons("darkTo", clock(dTo), ti > 0, ti < DARK_TO.length - 1)}
      </div>`) : ""}
    </div>
    <div class="st-rule tight"></div>
    <div class="st-card">
    <div class="st-kicker">RUHE-FRISTEN</div>
    ${stepper("Slideshow nach", "ohne Berührung", stepButtons("slideshowAfterMin", minutes(slide), stepDown(slide) !== undefined,
      (stepUp(slide) ?? Infinity) < off && stepUp(slide) <= SLIDESHOW_MAX))}
    ${stepper("Display aus nach", "immer später als die Slideshow",
      stepButtons("offAfterMin", minutes(off), (stepDown(off) ?? 0) > slide, stepUp(off) <= OFF_MAX))}
    </div>`;
}

// Live-Wert aus /api/sensor (null, bis die erste Antwort da ist). display.js tauscht nur dieses Stück jede Sekunde aus.
export function renderSensorLive(live) {
  const [mark, title, sub] = !live ? ["", "…", "frage den Sensor ab"]
    : !live.online ? [" warn", "Sensor antwortet nicht", "Kabel TX/RX und serielle Schnittstelle prüfen"]
    : live.present ? [" on", `Erkannt · ${(live.distanceCm / 100).toLocaleString("de-DE", { maximumFractionDigits: 1 })} m`, "Abstand zum nächsten Ziel"]
    : ["", "Niemand erkannt", "im eingestellten Bereich"];
  return `<span class="st-dot${mark}"></span><div class="st-wifi-text"><div class="st-wifi-name${mark === " warn" ? " warn" : ""}">${title}</div><div class="st-wifi-sub">${sub}</div></div>`;
}

// Nachtruhe in vollen Stunden; „Ab“ hat ganz unten „Aus“. Die Bereiche überlappen nie, from ≠ to ist also sicher.
export const NIGHT_FROM = [null, 19, 20, 21, 22, 23, 0, 1], NIGHT_TO = [4, 5, 6, 7, 8, 9, 10];
const clock = h => `${String(h).padStart(2, "0")}:00`;

// radarOff: Signale des Sensors werden ignoriert, nur Berührung weckt; der Live-Wert läuft trotzdem weiter.
function renderSensor({ sensor, sensorLive, night, radarOff }) {
  const { gates, sensitivity } = sensor;
  const fi = NIGHT_FROM.indexOf(night.from), ti = NIGHT_TO.indexOf(night.to);
  const off = night.from === null;
  return `
    <div class="st-card">
      <div class="st-kicker">${radarOff ? "SENSOR AUS · NUR BERÜHRUNG WECKT" : "LIVE"}</div>
      <div class="st-live-row">
        <div class="st-live" id="st-live">${renderSensorLive(sensorLive)}</div>
        <button type="button" class="st-switch" data-action="radar" aria-pressed="${!radarOff}">${radarOff ? "Aus" : "An"}<i></i></button>
      </div>
    </div>
    <div class="st-rule tight"></div>
    <div class="st-card">
      <div class="st-kicker">REICHWEITE</div>
      ${stepper("Erkennt bis", "Abstand vom Rahmen", stepButtons("gates", meters(gates), gates > MIN_GATES, gates < MAX_GATES))}
      <div class="st-kicker gap">EMPFINDLICHKEIT</div>
      ${segment("sensitivity", sensitivity, [["low", "Niedrig"], ["mid", "Mittel"], ["high", "Hoch"]])}
    </div>
    <div class="st-rule tight"></div>
    <div class="st-card">
      ${stepper("Nachtruhe", "Radar aus, nur Berührung weckt", `<div class="st-steppers">
        ${stepButtons("nightFrom", off ? "Aus" : clock(night.from), fi > 0, fi < NIGHT_FROM.length - 1)}
        ${off ? "" : stepButtons("nightTo", clock(night.to), ti > 0, ti < NIGHT_TO.length - 1)}
      </div>`)}
    </div>`;
}

// Theme = Aussehen aller Screens (Modern: bisheriges Layout, Sport: Sport-Edition.dc). Hell/Dunkel bleibt unter Anzeige.
// Farbtöne des hellen Sport-Designs, gleiche Werte wie in sport.css ([data-tone]): Hintergrund, Karten.
export const TONES = [["pale", "Hell", "#f2ebdd", "#fbf6ec"], ["warm", "Warm", "#ead9b9", "#f5ead3"], ["sand", "Sand", "#e3cca3", "#f0e0c0"]];
const SPORT_CARDS = ["#b04a26", "#c9922e", "#2f6470", "#5e6b2e"];

// Mini-Woche in festen Farben, unabhängig vom gerade aktiven Design.
function mini(kind, bg, paper) {
  const cards = kind === "sport" ? SPORT_CARDS.map(c => `<i style="background:${c}"></i>`) : SPORT_CARDS.map(() => "<i></i>");
  return `<span class="st-mini ${kind}" aria-hidden="true" style="--m-bg:${bg};--m-paper:${paper}"><b></b><span>${cards.join("")}</span><em></em></span>`;
}

function picker(key, value, options) {
  return `<div class="st-seg st-pick">${options.map(([v, label, preview]) =>
    `<button type="button" aria-pressed="${v === value}" data-set="${key}" data-value="${v}">${preview}<span>${label}</span></button>`).join("")}</div>`;
}

function renderCustomize({ settings }) {
  const skin = settings.skin ?? "modern";
  return `
    <div class="st-card">
      <div class="st-kicker">THEME</div>
      ${picker("skin", skin, [["modern", "Modern", mini("modern", "#f3f2f2", "#eae9e9")], ["sport", "Sport", mini("sport", TONES[2][2], TONES[2][3])]])}
    </div>
    ${skin === "sport" ? `
    <div class="st-rule tight"></div>
    <div class="st-card">
      <div class="st-kicker">FARBTON · HELLES THEME</div>
      ${picker("tone", settings.tone ?? "sand", TONES.map(([v, label, bg, paper]) => [v, label, mini("sport", bg, paper)]))}
    </div>` : ""}`;
}

function uptime(bootAt, d) {
  const h = Math.floor((d - bootAt) / 3600000);
  return h >= 24 ? `${Math.floor(h / 24)} T ${String(h % 24).padStart(2, "0")} h` : `${h} h ${Math.floor((d - bootAt) / 60000) % 60} min`;
}

function renderSystem({ d, daemon, app }) {
  const rows = [
    ["Software", app?.commit ? app.commit.slice(0, 7) + (app.demo ? " · Demo" : "") : "–"],
    ["IP-Adresse", daemon?.system?.ip ?? "–"],
    ["Läuft seit", app?.bootAt ? uptime(app.bootAt, d) : "–"],
    ["CPU", daemon?.cpuTemp != null ? `${Math.round(daemon.cpuTemp)} °C` : "–"]
  ];
  return `
    <div class="st-kicker st-modern">GERÄT</div>
    <div class="st-facts">${rows.map(([k, v]) => `<div class="st-fact"><span>${k}</span><span>${esc(v)}</span></div>`).join("")}</div>
    <div class="st-kicker st-modern">ADMIN-BEREICH</div>
    <div class="st-holds">${hold("admin-reset", "Passwort zurücksetzen", { warn: true })}${hold("factory", "Werkseinstellung", { warn: true })}</div>
    <div class="st-grow"></div>
    <div class="st-kicker st-modern">NEUSTART &amp; AUS</div>
    <div class="st-holds">${hold("reboot", "Neu starten", { big: true })}${hold("poweroff", "Herunterfahren", { big: true, warn: true })}</div>
    `;
}

// notice: Fehlermeldung der letzten Aktion (z. B. Neustart verweigert), steht in der Kopfzeile.
export function renderSettings(p) {
  const body = ({ status: renderStatus, display: renderDisplay, sensor: renderSensor, customize: renderCustomize, system: renderSystem }[p.tab] ?? renderStatus)(p);
  return `
    <header class="st-head">
      <button type="button" class="st-back" data-close><span aria-hidden="true">←</span><span>Einstellungen</span></button>
      ${p.notice ? `<div class="st-notice">${esc(p.notice)}</div>` : ""}
      <div class="st-clock">${hhmm(p.d)}</div>
    </header>
    <div class="rule"></div>
    <div class="st-main">
      <nav class="st-tabs">
        ${TABS.map(([k, label]) => `<button type="button" data-tab="${k}"${k === p.tab ? ' aria-current="page"' : ""}>${label}</button>`).join("")}
        <div class="st-grow"></div>
      </nav>
      <div class="st-divider"></div>
      <div class="st-body">${body}</div>
    </div>`;
}

// Vollbild nach Neustart/Herunterfahren, im Stil des Boot-Splash.
// Meldungen aus scripts/self-update.sh → Schritt 1 Laden, 2 Installieren, 3 Neustart; beim Rückfall Ring auf Schritt 2.
const UPDATE_STEPS = { "Führe Update-Skript aus": 2, "Starte neu": 3 };
export function renderUpdate(message) {
  const failed = message.startsWith("Fehler");
  const step = failed ? 2 : UPDATE_STEPS[message] ?? 1;
  const status = failed ? "Update fehlgeschlagen" : ["Update wird geladen", "Update wird installiert", "Fertig · startet neu"][step - 1];
  const dot = i => (failed && i === step ? " failed" : i < step || (i === step && !failed) ? " on" : "");
  return `
    <div class="up" aria-label="Update wird installiert">
      <div class="up-mark" role="img" aria-label="P. M."><div class="up-bar"></div><div class="up-letters"><div>P</div><div>M</div></div></div>
      <div class="up-dots" role="progressbar" aria-valuemin="0" aria-valuemax="3" aria-valuenow="${step}">${[1, 2, 3].map(i => `<span class="up-dot${dot(i)}"></span>`).join("")}</div>
      <div class="up-status" aria-live="polite">${status}</div>
    </div>`;
}

export function renderPower(action) {
  const reboot = action === "reboot";
  return `
    <div class="pw${reboot ? "" : " warn"}">
      <div class="pw-main"><div class="pw-bar"></div><div class="pw-title">${reboot ? "Startet<br>neu …" : "Fährt<br>herunter …"}</div></div>
      <div class="rule"></div>
      <div class="pw-foot">
        <span>${reboot ? "NICHT VOM STROM TRENNEN" : "STROM ERST TRENNEN, WENN DAS DISPLAY AUS IST"}</span>
        <span>${reboot ? "ZURÜCK IN CA. 40 S" : "CA. 15 S"}</span>
      </div>
      <div class="pw-track"><div style="animation-duration:${reboot ? 40 : 15}s"></div></div>
    </div>`;
}
