// Daemon: liefert Display und API aus, hält die Zustandsautomaten und meldet Änderungen per SSE.
// Ohne Abhängigkeiten, damit auf dem Pi kein npm install nötig ist.
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const configStore = require("./config");
const createBackend = require("./backend");
const createWeather = require("./weather");
const { createSync } = require("./sync");
const { createSystemAdapter } = require("./system");
const { createFrame, validate, SETUP } = require("./state");
const qr = require("./qr");
const { FrameError } = require("./errors");
const { createSlides } = require("./slides");
const { createAdmin } = require("./admin");
const { createUpdater } = require("./updater");
const { createReset } = require("./reset");
const demo = require("./demo");

const PORT = process.env.PORT || 8080;
const DEV = process.env.FRAME_ENV === "dev";
// Demo-Modus: siehe daemon/demo.js. Plan und Wetter kommen wie in der Entwicklung aus fixtures/.
const DEMO = configStore.DEMO;
// Zweiter Port für das Captive Portal (auf dem Pi 80, damit http://10.42.0.1/setup ohne Port reicht).
const PORTAL_PORT = process.env.FRAME_PORTAL_PORT;
const ROOT = path.join(__dirname, "..");
const DISPLAY_DIR = path.join(ROOT, "display");
const DEBUG_DIR = path.join(ROOT, "debug");
const PORTAL_DIR = path.join(ROOT, "portal");
const ADMIN_DIR = path.join(ROOT, "admin");
const FIXTURE_DIR = path.join(ROOT, "fixtures");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp"
};

// Fehlerschalter und Entwicklungs-Einstellungen; nur mit FRAME_ENV=dev änderbar.
// liveServer / liveGarmin / liveWeather: echte Abrufe statt Fixtures.
const sim = { wrongPassword: false, noInternet: false, keyRejected: false, liveServer: false, liveGarmin: false, liveWeather: false };
const dev = { theme: null, clockOffsetMs: 0, plan: "data.json" };
const DEADLINE_PRESETS = {
  normal: { slideshowAfterMin: configStore.DEFAULTS.slideshowAfterMin, offAfterMin: configStore.DEFAULTS.offAfterMin },
  short: { slideshowAfterMin: 10 / 60, offAfterMin: 30 / 60 }
};

const config = configStore.load();
if (DEMO && !configStore.exists()) {
  demo.seedConfig(config);
  configStore.save(config);
}
const system = createSystemAdapter({ dev: DEV, demo: DEMO, sim, port: PORT, sensor: config.sensor });
const backend = createBackend({ dev: DEV || DEMO, sim, fixture: () => path.join(FIXTURE_DIR, dev.plan),
  athleteptFixture: path.join(FIXTURE_DIR, "athletept.json"), garminFixture: path.join(FIXTURE_DIR, "garmin.json")
});
system.setBrightness(config.display.brightness);
// Der Zustand startet in AKTIV. Lief der Daemon vorher in AUS (z. B. Update in der Ruhe), sind Ausgang und Licht noch aus.
system.setBacklight(true);
const slides = createSlides(configStore.DATA_DIR);
const updater = createUpdater({ dev: DEV, rootDir: ROOT, baseDir: configStore.BASE_DIR, dataDir: configStore.DATA_DIR, config, port: PORT });
const frame = createFrame({
  system,
  config,
  saveConfig: configStore.save,
  hasImages: () => slides.count() > 0
});

// Auch während des Admin-Schritts, damit der Plan danach sofort da ist.
const ONLINE = [SETUP.READY, SETUP.ADMIN];
const sync = createSync({
  backend,
  weather: createWeather({ dev: DEV || DEMO, sim, fixture: path.join(FIXTURE_DIR, "weather.json") }),
  config,
  dataDir: configStore.DATA_DIR,
  isOnline: () => ONLINE.includes(frame.snapshot().setup)
});

// Sobald der Rahmen online geht (nach Start, Einrichtung oder Ausfall), sofort abgleichen.
let lastSetup = null;
frame.on("change", f => {
  if (ONLINE.includes(f.setup) && !ONLINE.includes(lastSetup)) sync.syncAll();
  lastSetup = f.setup;
});

// --- SSE ---

// Anfragen vom Pi selbst (Display im Kiosk-Browser). Nur sie sehen den Einmal-Code für das Admin-Passwort.
const LOCAL = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const isLocal = req => LOCAL.has(req.socket.remoteAddress);

// res → "local" (Display am Pi), "admin" (angemeldet) oder "public" (z. B. Handy im Portal)
const clients = new Map();
let displaySeen = false;
// Letztes Lebenszeichen der Display-Seite (POST /api/alive, etwa alle 20 s).
let displayBeat = 0;
const DISPLAY_BEAT_MS = 60 * 1000;

function message(level) {
  const f = frame.snapshot();
  // Ohne Login nur, was das Portal braucht: keine SSID, IP, Gesundheitsdaten oder Hotspot-Passwort.
  if (level === "public") return JSON.stringify({ frame: { setup: f.setup, connecting: f.connecting, error: f.error } });
  if (level !== "local") f.adminCode = null;
  // app.commit: Das Display lädt neu, wenn nach einem Update ein anderer Stand läuft.
  // bootAt: für „Läuft seit“ im Einstellungs-Screen. update: Meldung des laufenden Updates (Update-Screen) oder null.
  const app = { commit: updater.commit(), demo: DEMO, bootAt: Date.now() - os.uptime() * 1000, update: updater.running() };
  return JSON.stringify({ frame: f, sync: sync.status(), app, dev: DEV ? { ...dev, sim } : null });
}

function broadcast() {
  const data = {};
  for (const [res, level] of clients) res.write(data[level] ??= `data: ${message(level)}\n\n`);
}

frame.on("change", broadcast);
sync.on("change", broadcast);
// shortcut: endet das Skript ohne Abschlussmeldung, bleibt der Update-Screen bis zum nächsten Broadcast nach RUNNING_STALE_MS stehen.
updater.watch(broadcast);

// Kommentarzeile hält die Verbindung offen, falls ein Proxy sie sonst schließt.
setInterval(() => { for (const res of clients.keys()) res.write(": ping\n\n"); }, 25000);

function openEvents(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive"
  });
  // shortcut: Level gilt für die ganze Verbindung, auch wenn die Admin-Session währenddessen abläuft.
  const level = isLocal(req) ? "local" : admin.isAuthed(req) ? "admin" : "public";
  res.write(`retry: 2000\ndata: ${message(level)}\n\n`);
  // Einmal pro Boot ins Journal: scripts/pi-check.sh misst daraus die Zeit vom Einschalten bis zum Plan.
  if (isLocal(req) && !displaySeen) {
    displaySeen = true;
    console.log(`Display verbunden nach ${Math.round(os.uptime())} s Systemlaufzeit`);
  }
  clients.set(res, level);
  req.on("close", () => clients.delete(res));
}

// --- Hilfen ---

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Nicht gefunden");
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  });
}

function sendStatic(res, dir, rel) {
  const file = path.join(dir, rel);
  if (!file.startsWith(dir + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  sendFile(res, file);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      // Mit Fehler, sonst kommt weder "end" noch "error" und das Promise bleibt offen.
      if (body.length > 64 * 1024) req.destroy(new FrameError("TOO_LARGE", "Anfrage ist zu groß"));
    });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (err) { reject(err); }
    });
    req.on("error", reject);
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    // Zu große Uploads werden zu Ende gelesen und verworfen, damit der Browser die Fehlermeldung noch bekommt.
    req.on("data", chunk => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) reject(new FrameError("TOO_LARGE", "Datei ist zu groß"));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

const resetScript = createReset({ rootDir: ROOT, baseDir: configStore.BASE_DIR, demo: DEMO });
const admin = createAdmin({
  config,
  saveConfig: configStore.save,
  frame,
  sync,
  slides,
  backend,
  updater,
  system,
  reset: resetScript,
  demo: DEMO,
  dataDir: configStore.DATA_DIR,
  http: { sendJson, sendStatic, readJson, readBody, ADMIN_DIR }
});

const listFixtures = () => fs.readdirSync(FIXTURE_DIR).filter(f => /^data.*\.json$/.test(f)).sort();

// --- Dev-Leiste ---

const DEBUG_ACTIONS = {
  motion: () => system.triggerMotion(),
  // OFFLINE und READY erzwingen setzt „Kein Internet“ passend, damit die Verbindungsprüfung den Zustand hält.
  force: body => {
    if (body.setup === "OFFLINE") sim.noInternet = true;
    if (body.setup === "READY" || body.setup === "SETUP_ADMIN") sim.noInternet = false;
    return frame.force(body);
  },
  reset: () => frame.reset(),
  portal: () => frame.portalOpened(),
  submit: body => frame.submit(body),
  deadlines: ({ preset }) => DEADLINE_PRESETS[preset] && frame.setDeadlines(DEADLINE_PRESETS[preset]),
  sim: ({ key, value }) => {
    if (!(key in sim)) return;
    sim[key] = Boolean(value);
    if (key === "noInternet") frame.check();
    if (key === "liveServer" || key === "keyRejected") sync.syncPlan();
    if (key === "liveGarmin" || key === "keyRejected") sync.syncGarmin();
    if (key === "liveWeather") sync.syncWeather();
  },
  // Garmin-Key ohne Admin-Login setzen; leer entfernt die Quelle. Mit Fixtures geht jeder Key.
  garmin: ({ apiKey }) => {
    const key = String(apiKey ?? "").trim();
    config.garmin = key ? { apiKey: key } : null;
    configStore.save(config);
    return key ? sync.syncGarmin() : sync.syncPlan();
  },
  sync: () => sync.syncAll(),
  clock: ({ now }) => { dev.clockOffsetMs = now ? Date.parse(now) - Date.now() : 0; },
  theme: ({ theme }) => { dev.theme = theme === "dark" || theme === "light" ? theme : null; },
  plan: ({ file }) => {
    if (!listFixtures().includes(file)) return;
    dev.plan = file;
    return sync.syncPlan();
  }
};

async function handleDebug(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, { error: "Ungültiges JSON" });
  }
  const action = Object.hasOwn(DEBUG_ACTIONS, body.action) && DEBUG_ACTIONS[body.action];
  if (!action) return sendJson(res, 404, { error: `Unbekannte Aktion: ${body.action}` });
  try {
    await action(body);
  } catch (err) {
    return sendJson(res, 409, { error: err.message });
  }
  broadcast();
  sendJson(res, 200, { ok: true });
}

// --- Einstellungs-Screen am Rahmen ---

// Ohne Admin-Login, dafür nur vom Display auf dem Pi (localhost). Gefährliches bestätigt das Display durch 2 s Halten.
const FRAME_ACTIONS = {
  sync: () => sync.syncAll(),
  settings: body => admin.updateSettings({ display: body.display, deadlines: body.deadlines, sensor: body.sensor, night: body.night, radarOff: body.radarOff }),
  "wifi-reset": () => frame.reset({ keepAdmin: true }),
  "admin-reset": () => admin.resetPassword(),
  factory: () => resetScript("factory"),
  // Nicht abwarten: Das Verbinden dauert bis zu 2 Minuten, den Verlauf zeigt das Display per SSE.
  "wifi-restore": () => void frame.restoreWifi().catch(err => console.error(err)),
  reboot: () => system.power("reboot"),
  poweroff: () => system.power("poweroff")
};

async function handleFrameAction(req, res, name) {
  if (!isLocal(req)) return sendJson(res, 403, { error: "Nur am Rahmen" });
  // hasOwn: sonst liefern "constructor" & Co. geerbte Funktionen von Object.prototype.
  const action = Object.hasOwn(FRAME_ACTIONS, name) && FRAME_ACTIONS[name];
  if (!action) return sendJson(res, 404, { error: "Unbekannt" });
  try {
    await action(await readJson(req));
  } catch (err) {
    return sendJson(res, err.code === "INVALID" ? 400 : 409, { error: err.message });
  }
  sendJson(res, 200, { ok: true });
}

// --- Einrichtung (Captive Portal) ---

const inSetup = () => {
  const f = frame.snapshot();
  return (f.setup === SETUP.HOTSPOT || f.setup === SETUP.ACCOUNT) && !f.connecting;
};

// Prüfadressen, mit denen Android, iOS und Windows nach einem Captive Portal suchen.
const CAPTIVE_PROBES = new Set([
  "/generate_204", "/gen_204", "/hotspot-detect.html", "/library/test/success.html",
  "/connecttest.txt", "/ncsi.txt", "/redirect", "/success.txt", "/canonical.html"
]);

function redirect(res, location) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
  res.end();
}

function sendSvg(res, svg) {
  res.writeHead(200, { "Content-Type": MIME[".svg"], "Cache-Control": "no-store" });
  res.end(svg);
}

async function handleSetupSubmit(req, res) {
  let input;
  try {
    input = validate(await readJson(req));
  } catch (err) {
    return sendJson(res, 400, { error: err.code === "INVALID" ? err.message : "Ungültige Eingabe" });
  }
  if (!inSetup()) return sendJson(res, 409, { error: "Keine Einrichtung aktiv" });
  // Erst antworten, dann verbinden: Sobald der Hotspot schließt, verliert das Handy die Verbindung.
  sendJson(res, 202, { ok: true });
  frame.submit(input).catch(err => console.error(err));
}

// Liefert true, wenn die Anfrage zur Einrichtung gehörte.
function routeSetup(req, res, pathname) {
  // Während der Einrichtung führt jede Prüfadresse (und auf dem Pi jeder fremde Host) zum Portal.
  const foreignHost = !DEV && !DEMO && req.headers.host && !/^(localhost|127\.0\.0\.1|10\.42\.0\.1|rahmen\.local)(:\d+)?$/.test(req.headers.host);
  if (inSetup() && (CAPTIVE_PROBES.has(pathname) || foreignHost)) {
    redirect(res, system.portalUrl());
    return true;
  }
  if (pathname === "/setup") {
    // Der Pi selbst zählt nicht: dnsmasq löst im Hotspot auch für ihn jeden Namen auf 10.42.0.1 auf, Chromium folgt
    // der Umleitung oben und landete hier, und der Rahmen sprang vor jedem Handy zu Schritt 2 (ohne Hotspot-Passwort).
    const from = req.socket.remoteAddress ?? "";
    console.log(`Portal aufgerufen von ${from} (${req.headers["user-agent"] ?? "?"})`);
    if (!/(^|:)10\.42\.0\.1$/.test(from)) frame.portalOpened();
    sendStatic(res, PORTAL_DIR, "index.html");
    return true;
  }
  if (pathname.startsWith("/setup/")) {
    sendStatic(res, PORTAL_DIR, pathname.slice("/setup/".length));
    return true;
  }
  if (pathname === "/api/setup" && req.method === "POST") {
    handleSetupSubmit(req, res);
    return true;
  }
  if (pathname === "/api/setup/networks") {
    if (!inSetup()) sendJson(res, 409, { error: "Keine Einrichtung aktiv" });
    else system.scanWifi().then(list => sendJson(res, 200, list), err => sendJson(res, 500, { error: err.message }));
    return true;
  }
  if (pathname === "/api/setup/qr/wifi.svg") {
    const { hotspot } = frame.snapshot();
    if (hotspot) sendSvg(res, qr.toSvg(qr.wifiPayload(hotspot)));
    else sendJson(res, 404, { error: "Kein Hotspot aktiv" });
    return true;
  }
  if (pathname === "/api/setup/qr/portal.svg") {
    sendSvg(res, qr.toSvg(system.portalUrl()));
    return true;
  }
  // Admin-QR mit Einmal-Code: nur für das Display auf dem Pi.
  if (pathname === "/api/setup/qr/admin.svg") {
    const code = frame.adminCode();
    if (code && isLocal(req)) sendSvg(res, qr.toSvg(`${system.adminUrl()}?code=${code}`));
    else sendJson(res, 404, { error: "Kein Admin-Code aktiv" });
    return true;
  }
  return false;
}

// --- Routen ---

function handle(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    // Kaputtes %-Escape: sonst würde der Wurf den ganzen Daemon beenden.
    res.writeHead(400);
    return res.end();
  }

  if (routeSetup(req, res, pathname)) return;
  if (admin.route(req, res, pathname)) return;
  // Slideshow-Bilder: für das Display und angemeldete Admins.
  if (pathname === "/api/slides" || pathname.startsWith("/api/slides/")) {
    if (!isLocal(req) && !admin.isAuthed(req)) return sendJson(res, 401, { error: "Nicht angemeldet" });
    if (pathname === "/api/slides") return sendJson(res, 200, slides.list());
    const file = slides.file(pathname.slice("/api/slides/".length));
    return file ? sendFile(res, file) : sendJson(res, 404, { error: "Nicht gefunden" });
  }
  // Live-Wert des Radars; Display und Admin fragen ihn nur ab, solange die Sensor-Einstellung offen ist.
  if (pathname === "/api/sensor") {
    if (!isLocal(req) && !admin.isAuthed(req)) return sendJson(res, 401, { error: "Nicht angemeldet" });
    return sendJson(res, 200, system.sensor());
  }
  if (pathname === "/events") return openEvents(req, res);
  // commit: damit self-update.sh nach dem Neustart prüfen kann, ob der neue Stand läuft.
  // display: Die Display-Seite meldet sich regelmäßig über /api/alive; scripts/kiosk.sh startet den Kiosk neu, wenn das
  // ausbleibt. Ein offenes /events allein reicht nicht: Eine eingefrorene Seite hält die Verbindung trotzdem offen.
  // ok: Display lebt und der Radar antwortet (nur Info; self-update.sh prüft display). screen nur zur Info, aus ist im Ruhemodus normal.
  if (pathname === "/health") {
    const display = Date.now() - displayBeat < DISPLAY_BEAT_MS;
    const sensor = system.sensor().online;
    return sendJson(res, 200, { ok: display && sensor, commit: updater.commit(), demo: DEMO, display, sensor, screen: system.status().backlight });
  }
  if (pathname.startsWith("/api/frame/") && req.method === "POST") return handleFrameAction(req, res, pathname.slice("/api/frame/".length));
  if (pathname === "/api/alive" && req.method === "POST") {
    if (!isLocal(req)) return sendJson(res, 403, { error: "Nur am Rahmen" });
    displayBeat = Date.now();
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === "/api/activity" && req.method === "POST") {
    frame.activity();
    return sendJson(res, 200, { ok: true });
  }
  // Letzter Stand aus dem Sync; Plan im Server-Format (übersetzt wird im Display), Wetter schon übersetzt.
  if (pathname === "/api/plan" || pathname === "/api/weather") {
    if (!isLocal(req) && !admin.isAuthed(req)) return sendJson(res, 401, { error: "Nicht angemeldet" });
    const data = pathname === "/api/plan" ? sync.plan() : sync.weather();
    return data ? sendJson(res, 200, data) : sendJson(res, 404, { error: "Noch kein Stand" });
  }

  if (DEV) {
    if (pathname === "/api/debug" && req.method === "POST") return handleDebug(req, res);
    if (pathname === "/api/debug/fixtures") return sendJson(res, 200, listFixtures());
    if (pathname === "/debug") return sendStatic(res, DEBUG_DIR, "index.html");
    if (pathname.startsWith("/debug/")) return sendStatic(res, DEBUG_DIR, pathname.slice("/debug/".length));
  }

  const rel = pathname === "/" || pathname === "/display" ? "index.html" : pathname.replace(/^\/+/, "");
  // Die Rahmen-UI nur für den Kiosk am Pi (im Dev auch fürs Handy); andere landen im Admin. CSS/Fonts bleiben offen, Admin und Portal nutzen sie.
  if (rel === "index.html" && !DEV && !isLocal(req)) return redirect(res, inSetup() ? system.portalUrl() : "/admin");
  sendStatic(res, DISPLAY_DIR, rel);
}

// Port belegt o. Ä.: mit Klartext im Log beenden; systemd startet neu und greift notfalls zur Rettung.
http.createServer(handle).on("error", err => {
  console.error(`Port ${PORT}: ${err.message}`);
  process.exit(1);
}).listen(PORT, () => {
  const notes = [DEV && `Dev-Leiste: http://localhost:${PORT}/debug`, DEMO && "Demo-Modus"].filter(Boolean).join(", ");
  console.log(`Trainingsrahmen läuft auf http://localhost:${PORT}${notes ? ` (${notes})` : ""}`);
  frame.boot();
});
// Ohne Port 80 läuft das Portal weiter über PORT; nur das automatische Öffnen auf dem Handy fehlt dann.
if (PORTAL_PORT && PORTAL_PORT !== String(PORT)) {
  http.createServer(handle).on("error", err => console.error(`Portal-Port ${PORTAL_PORT} nicht verfügbar: ${err.message}`)).listen(PORTAL_PORT);
}
