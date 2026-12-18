// node --test daemon/
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const { createFrame, validate, validateAthletept, isNight, SETUP } = require("./state");

const invalid = { code: "INVALID" };

test("validateAthletept", () => {
  assert.deepEqual(validateAthletept({ url: " https://a.de ", apiKey: "k" }), { url: "https://a.de", apiKey: "k" });
  assert.equal(validateAthletept({ url: "", apiKey: "" }), null);
  assert.equal(validateAthletept(undefined), null);
  assert.throws(() => validateAthletept({ url: "javascript:alert(1)", apiKey: "k" }), invalid);
  assert.throws(() => validateAthletept({ url: "https://a.de", apiKey: "" }), invalid);
});

test("validate", () => {
  // Zugänge im Portal-Input werden ignoriert, die gibt es nur im Admin-Bereich.
  // SSID bleibt, wie sie ist: Leerzeichen am Rand können zum Namen gehören.
  const input = { wifi: { ssid: " Heim ", password: "geheim123" }, server: { url: "https://s.de", apiKey: "k" } };
  assert.deepEqual(validate(input), { wifi: { ssid: " Heim ", password: "geheim123" } });
  assert.throws(() => validate({ ...input, wifi: { ssid: " " } }), invalid);
  assert.throws(() => validate({ wifi: { ssid: "Heim", password: "kurz" } }), invalid);
  assert.throws(() => validate({ wifi: { ssid: "Heim", password: "x".repeat(65) } }), invalid);
  assert.deepEqual(validate({ wifi: { ssid: "Offen", password: "" } }), { wifi: { ssid: "Offen", password: "" } });
});

test("Einrichtung nur mit WLAN; WLAN ändern behält die Zugänge", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const system = {
    events: new EventEmitter(),
    startHotspot: async () => ({ ssid: "Rahmen-TEST", password: "pw" }),
    stopHotspot: async () => {},
    connectWifi: async () => {},
    checkInternet: async () => true,
    portalUrl: () => null,
    adminUrl: () => null,
    status: () => ({})
  };
  const server = { url: "https://s.de", apiKey: "k" };
  const config = { wifi: null, server, admin: { salt: "s", hash: "h" }, slideshowAfterMin: 1, offAfterMin: 2 };
  const frame = createFrame({ system, config, saveConfig: () => {}, hasImages: () => false });
  await frame.boot();
  await frame.submit({ wifi: { ssid: "Heim", password: "geheim123" } });
  assert.equal(frame.snapshot().setup, SETUP.READY);
  assert.deepEqual(config.wifi, { ssid: "Heim", password: "geheim123" });
  // Passwort vergessen: zurück nach SETUP_ADMIN mit neuem Einmal-Code, Zugänge bleiben.
  frame.resetAdmin();
  assert.equal(config.admin, null);
  assert.equal(frame.snapshot().setup, SETUP.ADMIN);
  assert.ok(frame.adminCode());
  assert.equal(config.server, server);
  config.admin = { salt: "s", hash: "h" };
  frame.adminCompleted();
  assert.equal(frame.snapshot().setup, SETUP.READY);
  await frame.reset({ keepAdmin: true });
  assert.equal(config.wifi, null);
  assert.equal(config.server, server);
  // „Altes WLAN“ am Display holt das vorige WLAN zurück; Werkseinstellung vergisst es.
  assert.equal(frame.snapshot().restorable, true);
  await frame.restoreWifi();
  assert.equal(frame.snapshot().setup, SETUP.READY);
  assert.deepEqual(config.wifi, { ssid: "Heim", password: "geheim123" });
  await frame.reset();
  assert.equal(config.server, null);
  assert.equal(frame.snapshot().restorable, false);
  assert.throws(() => frame.restoreWifi(), invalid);
});

test("Einrichtung: Internet erst kurz nach dem Verbinden erreichbar → trotzdem fertig", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let checks = 0;
  const system = {
    events: new EventEmitter(),
    startHotspot: async () => ({ ssid: "Rahmen-TEST", password: "pw" }),
    stopHotspot: async () => {},
    connectWifi: async () => {},
    checkInternet: async () => ++checks > 1,
    readCpuTemp: async () => null,
    portalUrl: () => null,
    adminUrl: () => null,
    status: () => ({})
  };
  const config = { wifi: null, server: null, admin: { salt: "s", hash: "h" }, slideshowAfterMin: 1, offAfterMin: 2 };
  const frame = createFrame({ system, config, saveConfig: () => {}, hasImages: () => false });
  await frame.boot();
  const done = frame.submit({ wifi: { ssid: "Heim", password: "geheim123" } });
  for (let i = 0; i < 5; i++) {
    await new Promise(setImmediate);
    t.mock.timers.tick(2000);
  }
  await done;
  assert.deepEqual(config.wifi, { ssid: "Heim", password: "geheim123" });
  assert.equal(frame.snapshot().error, null);
});

test("Radar: Annäherung zeigt die Slideshow, erst Touch die Wochenansicht", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const system = {
    events: new EventEmitter(),
    connectWifi: async () => { throw new Error("kein WLAN"); },
    checkInternet: async () => false,
    readCpuTemp: async () => null,
    setBacklight: () => {},
    portalUrl: () => null,
    adminUrl: () => null,
    status: () => ({})
  };
  const config = { wifi: { ssid: "x" }, server: { url: "https://s.de" }, slideshowAfterMin: 1, offAfterMin: 2, approachSlideshow: true };
  const frame = createFrame({ system, config, saveConfig: () => {}, hasImages: () => true });
  await frame.boot();
  t.mock.timers.tick(2 * 60 * 1000);
  assert.equal(frame.snapshot().rest, "AUS");
  system.events.emit("presence", true);
  assert.equal(frame.snapshot().rest, "SLIDESHOW");
  system.events.emit("presence", false);
  assert.equal(frame.snapshot().rest, "SLIDESHOW", "Weggehen weckt nicht die Wochenansicht");
  frame.activity();
  assert.equal(frame.snapshot().rest, "AKTIV");
  system.events.emit("presence", true);
  assert.equal(frame.snapshot().rest, "AKTIV", "aktive Ansicht bleibt");
});

test("Radar: Fristen ruhen, solange jemand da ist", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const system = {
    events: new EventEmitter(),
    connectWifi: async () => { throw new Error("kein WLAN"); },
    checkInternet: async () => false,
    readCpuTemp: async () => null,
    setBacklight: () => {},
    portalUrl: () => null,
    adminUrl: () => null,
    status: () => ({})
  };
  const config = { wifi: { ssid: "x" }, server: { url: "https://s.de" }, slideshowAfterMin: 1, offAfterMin: 2 };
  const frame = createFrame({ system, config, saveConfig: () => {}, hasImages: () => false });
  await frame.boot();
  assert.equal(frame.snapshot().setup, SETUP.OFFLINE);
  system.events.emit("presence", true);
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(frame.snapshot().rest, "AKTIV");
  system.events.emit("presence", false);
  t.mock.timers.tick(60 * 1000);
  assert.equal(frame.snapshot().rest, "AUS");
});

test("Hotspot: Fehlstart wird angezeigt und nach 30 s wiederholt", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "error", () => {});
  let attempts = 0;
  const system = {
    events: new EventEmitter(),
    startHotspot: async () => {
      if (++attempts === 1) throw new Error("hostapd startet nicht");
      return { ssid: "Rahmen-TEST", password: "pw" };
    },
    portalUrl: () => "http://10.42.0.1/setup",
    adminUrl: () => null,
    status: () => ({})
  };
  const frame = createFrame({ system, config: { wifi: null, server: null }, saveConfig: () => {}, hasImages: () => false });
  await frame.boot();
  assert.equal(frame.snapshot().setup, SETUP.HOTSPOT);
  assert.equal(frame.snapshot().error.code, "HOTSPOT_FAILED");
  t.mock.timers.tick(30 * 1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(frame.snapshot().setup, SETUP.HOTSPOT);
});

test("isNight: über Mitternacht, am selben Tag, aus", () => {
  const at = h => new Date(2026, 10, 27, h, 30);
  const night = { from: 22, to: 7 };
  assert.deepEqual([21, 22, 0, 6, 7].map(h => isNight(night, at(h))), [false, true, true, true, false]);
  assert.deepEqual([0, 1, 4, 5].map(h => isNight({ from: 1, to: 5 }, at(h))), [false, true, true, false]);
  assert.equal(isNight({ from: null, to: 7 }, at(23)), false);
});

test("Nachtruhe: Radar weckt das Display nicht, Fristen laufen trotz Präsenz", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const system = {
    events: new EventEmitter(),
    connectWifi: async () => { throw new Error("kein WLAN"); },
    checkInternet: async () => false,
    readCpuTemp: async () => null,
    setBacklight: () => {},
    portalUrl: () => null,
    adminUrl: () => null,
    status: () => ({})
  };
  // Nachtruhe genau in der laufenden Stunde.
  const h = new Date().getHours();
  const config = { wifi: { ssid: "x" }, slideshowAfterMin: 1, offAfterMin: 2, night: { from: h, to: (h + 1) % 24 } };
  const frame = createFrame({ system, config, saveConfig: () => {}, hasImages: () => false });
  await frame.boot();
  // Start in der Nachtruhe: Display gleich aus, nicht erst nach der Frist.
  assert.equal(frame.snapshot().rest, "AUS");
  system.events.emit("presence", true);
  t.mock.timers.tick(60 * 1000);
  assert.equal(frame.snapshot().rest, "AUS");
  system.events.emit("presence", false);
  system.events.emit("presence", true);
  assert.equal(frame.snapshot().rest, "AUS");
  // Nachtruhe aus: wer da ist, weckt sofort.
  frame.setNight({ from: null, to: 7 });
  assert.equal(frame.snapshot().rest, "AKTIV");
});

test("Radar aus: Präsenz zählt nicht, Display bleibt beim Start an; wieder an weckt", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const system = {
    events: new EventEmitter(),
    connectWifi: async () => { throw new Error("kein WLAN"); },
    checkInternet: async () => false,
    readCpuTemp: async () => null,
    setBacklight: () => {},
    portalUrl: () => null,
    adminUrl: () => null,
    status: () => ({})
  };
  const config = { wifi: { ssid: "x" }, slideshowAfterMin: 1, offAfterMin: 2, night: { from: null, to: 7 }, radarOff: true };
  const frame = createFrame({ system, config, saveConfig: () => {}, hasImages: () => false });
  await frame.boot();
  assert.equal(frame.snapshot().rest, "AKTIV");
  system.events.emit("presence", true);
  t.mock.timers.tick(60 * 1000);
  assert.equal(frame.snapshot().rest, "AUS");
  frame.setRadarOff(false);
  assert.equal(frame.snapshot().rest, "AKTIV");
  assert.equal(frame.snapshot().radarOff, false);
});
