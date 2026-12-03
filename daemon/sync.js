// Holt Plan und Wetter regelmäßig und legt beides auf der Daten-Partition ab, damit nach einem Neustart
// ohne Netz der letzte Stand angezeigt wird. Abgerufen wird nur, solange der Rahmen online ist (READY oder SETUP_ADMIN).
const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const { writeAtomic } = require("./config");
const { mergePlans } = require("./athletept");
const { today, monday, withRecovery, withActivities } = require("./garmin");

const PLAN_INTERVAL_MS = 10 * 60 * 1000;
const WEATHER_INTERVAL_MS = 30 * 60 * 1000;
// Garmin nennt keine Rate-Limits; die Uhr synchronisiert ohnehin nur ab und zu.
const GARMIN_INTERVAL_MS = 30 * 60 * 1000;

const toError = err => ({ code: err.code ?? "UNKNOWN", message: err.message });

// Ein Eintrag pro Datei: { fetchedAt, data }. Schreiben atomar wie bei der Konfiguration.
function createCache(dir) {
  const file = name => path.join(dir, `${name}.json`);
  return {
    read(name) {
      try { return JSON.parse(fs.readFileSync(file(name), "utf8")); } catch { return null; }
    },
    write: (name, entry) => writeAtomic(file(name), JSON.stringify(entry))
  };
}

function createSync({ backend, weather, config, dataDir, isOnline }) {
  const emitter = new EventEmitter();
  const cache = createCache(path.join(dataDir, "cache"));
  // plan: Sport-Analytics, athletept: AthletePT, garmin: Erholungswerte. Jede Quelle hat ihren eigenen Cache,
  // damit ein Ausfall der einen den letzten Stand der anderen nicht verdrängt.
  const entries = { plan: cache.read("plan"), athletept: cache.read("athletept"), garmin: cache.read("garmin"), weather: cache.read("weather") };
  const errors = { plan: null, athletept: null, garmin: null, weather: null };
  const running = { plan: false, athletept: false, garmin: false, weather: false };
  // Während eines Abrufs angefordert (z. B. neuer Key gespeichert): danach noch einmal abrufen.
  const again = { plan: false, athletept: false, garmin: false, weather: false };
  // Eine entfernte Quelle zählt nicht mehr, auch wenn ihr Cache noch liegt.
  const sports = () => (config.server ? entries.plan : null);
  const athletept = () => (config.athletept ? entries.athletept : null);
  const garmin = () => (config.garmin ? entries.garmin : null);

  const source = (name, configured) => ({ configured, at: entries[name]?.fetchedAt ?? null, error: errors[name], running: running[name] });

  // Gemeinsamer Ablauf für Plan und Wetter: abrufen, cachen, Fehler merken, Änderung melden.
  async function run(name, load) {
    if (running[name]) {
      again[name] = true;
      return;
    }
    running[name] = true;
    emitter.emit("change");
    try {
      const data = await load();
      if (data === undefined) return;
      entries[name] = { fetchedAt: Date.now(), data };
      cache.write(name, entries[name]);
      errors[name] = null;
    } catch (err) {
      errors[name] = toError(err);
    } finally {
      running[name] = false;
      emitter.emit("change");
    }
    if (again[name]) {
      again[name] = false;
      await run(name, load);
    }
  }

  const syncPlan = () => Promise.all([
    run("plan", () => (config.server ? backend.fetchPlan(config.server) : undefined)),
    run("athletept", () => (config.athletept ? backend.fetchAthletept(config.athletept) : undefined))
  ]);
  const syncGarmin = () => run("garmin", () => (config.garmin ? backend.fetchGarmin(config.garmin, garmin()?.data?.recovery?.hrvHistory) : undefined));
  const syncWeather = () => run("weather", () => weather.fetch(config.location));
  const syncAll = () => Promise.all([syncPlan(), syncGarmin(), syncWeather()]);

  setInterval(() => { if (isOnline()) syncPlan(); }, PLAN_INTERVAL_MS);
  setInterval(() => { if (isOnline()) syncGarmin(); }, GARMIN_INTERVAL_MS);
  setInterval(() => { if (isOnline()) syncWeather(); }, WEATHER_INTERVAL_MS);

  // Nach Key-Wechsel oder Entfernen: alter Stand gehört zu einem anderen Konto und darf nicht mehr erscheinen.
  function forget(name) {
    entries[name] = null;
    errors[name] = null;
    cache.write(name, null);
    emitter.emit("change");
  }

  return {
    syncAll,
    forget,
    syncPlan,
    syncGarmin,
    syncWeather,
    plan: () => {
      // Ein Wochenplan von letzter Woche ist offline nach dem Wochenwechsel falsch, nicht nur alt.
      const thisWeek = e => (e && monday(new Date(e.fetchedAt)) === monday() ? e.data : null);
      const merged = mergePlans(thisWeek(sports()), thisWeek(athletept()));
      // Garmin-Erholung gilt nur am Tag des Abrufs, sonst stünden nach einer Nacht offline Schlaf und HRV von gestern da.
      // Das Display lädt beim Datumswechsel neu.
      const g = garmin();
      const recovery = g && today(new Date(g.fetchedAt)) === today() ? g.data?.recovery : null;
      return withActivities(withRecovery(merged, recovery), g?.data?.activities);
    },
    // Wetter von gestern zeigt „heute“ falsch an; dann lieber keins.
    weather: () => {
      const w = entries.weather;
      return w && today(new Date(w.fetchedAt)) === today() ? w.data : null;
    },
    // Für Display und Dev-Leiste: Zeitpunkte des letzten Stands und letzte Fehler.
    status: () => ({
      // Neuester Stand aller Quellen, damit das Display bei jeder Änderung neu zeichnet.
      planAt: Math.max(sports()?.fetchedAt ?? 0, athletept()?.fetchedAt ?? 0, garmin()?.fetchedAt ?? 0) || null,
      weatherAt: entries.weather?.fetchedAt ?? null,
      planError: (config.server ? errors.plan : null) ?? (config.athletept ? errors.athletept : null) ?? (config.garmin ? errors.garmin : null),
      // Für die Dev-Leiste: Garmin getrennt, null ohne Key.
      garminAt: garmin()?.fetchedAt ?? null,
      garminError: config.garmin ? errors.garmin : null,
      weatherError: errors.weather,
      // Für den Einstellungs-Screen: jede Quelle einzeln.
      sources: {
        plan: source("plan", Boolean(config.server)),
        athletept: source("athletept", Boolean(config.athletept)),
        garmin: source("garmin", Boolean(config.garmin)),
        weather: source("weather", true)
      }
    }),
    on: emitter.on.bind(emitter)
  };
}

module.exports = { createSync };
