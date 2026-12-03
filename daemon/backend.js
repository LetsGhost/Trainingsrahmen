// Zugriff auf die Trainings-Backends:
// - Sport-Analytics (config.server, im Admin-Bereich einzutragen): GET {url}/data mit Header x-api-key.
// - AthletePT 3.0 (config.athletept, optional): GET {url}/api/v1/me/week und /me/plan mit Bearer-Key;
//   daemon/athletept.js baut daraus das Format des Sport-Analytics-Backends.
// - Garmin Personal API (config.garmin, optional): Schlaf, HRV, Ruhepuls und Body Battery, siehe daemon/garmin.js.
// Das Format der Antwort kennt nur display/js/adapter.js; hier wird nur geprüft, dass es nach einem Plan aussieht.
// In der Entwicklung kommen die Pläne aus den Fixtures, außer die Dev-Leiste schaltet „Echter Server“ ein.
const fs = require("fs");
const { FrameError } = require("./errors");
const athletept = require("./athletept");
const garmin = require("./garmin");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const TIMEOUT_MS = 10000;
// status hängt am Fehler, damit Aufrufer einzelne Antworten (z. B. 404 = kein Plan) anders behandeln können.
const fail = (code, message, status) => Object.assign(new FrameError(code, message), { status });
const KEY_REJECTED = status => fail("KEY_REJECTED", "API-Key abgelehnt – im Admin-Bereich unter Dienste neu eintragen", status);
const UNREACHABLE = () => new FrameError("SERVER_UNREACHABLE", "Server nicht erreichbar, neuer Versuch läuft automatisch");

async function get(url, headers, method = "GET") {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch {
    throw UNREACHABLE();
  }
  if (res.status === 401 || res.status === 403) throw KEY_REJECTED(res.status);
  if (res.status === 429 || res.status >= 500) throw fail("SERVER_BUSY", `Server überlastet oder gestört (${res.status}), löst sich meist von selbst`, res.status);
  if (!res.ok) throw fail("SERVER_ERROR", `Server antwortet mit ${res.status} – Adresse im Admin-Bereich prüfen`, res.status);
  return res.text();
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new FrameError("BAD_DATA", "Server liefert kein gültiges JSON – Adresse im Admin-Bereich prüfen");
  }
}

function parsePlan(text) {
  const data = parseJson(text);
  if (!Array.isArray(data?.trainingsweek)) throw new FrameError("BAD_DATA", "Antwort enthält keinen Wochenplan – Adresse im Admin-Bereich prüfen");
  return data;
}

// Wer die volle Adresse mit „/data“ einträgt, soll nicht bei …/data/data landen.
const requestSports = ({ url, apiKey }) => get(url.replace(/\/+$/, "").replace(/\/data$/, "") + "/data", { "x-api-key": apiKey });

async function requestAthletept({ url, apiKey }) {
  const base = athletept.apiBase(url);
  const headers = { Authorization: `Bearer ${apiKey}` };
  // Ohne aktiven Plan antwortet AthletePT womöglich mit 404; das ist kein Fehler, nur eine Woche ohne Übungen.
  const plan = get(`${base}/me/plan`, headers).catch(err => { if (err.status === 404) return "null"; throw err; });
  const [week, planText] = await Promise.all([get(`${base}/me/week`, headers), plan]);
  return athletept.toTrainingsweek(parseJson(week), parseJson(planText));
}

// Garmin hat für einen Tag ohne Daten keinen Inhalt (204) oder einen leeren.
const parseOptional = text => (text.trim() ? parseJson(text) : null);

// Token im Speicher; neu getauscht wird, wenn es in weniger als einer Stunde abläuft oder der Key wechselt.
let garminToken = null;
async function bearerToken(apiKey) {
  if (garminToken?.apiKey === apiKey && garminToken.expiresAt - Date.now() > 60 * 60 * 1000) return garminToken.token;
  // Das Token kommt als reiner Text; mit Accept: application/json antwortet Garmin 406.
  const token = (await get(garmin.TOKEN_URL, { Authorization: `ApiKey ${apiKey}`, Accept: "*/*" }, "POST").catch(err => {
    // Ein ungültiger oder abgelaufener Key kommt beim Tausch als 400 zurück, nicht nur als 401/403.
    if ([400, 401, 403].includes(err.status)) {
      throw fail("KEY_REJECTED", "Key abgelehnt oder abgelaufen – in Garmin Connect neuen Personal-API-Key anlegen und im Admin-Bereich eintragen", err.status);
    }
    throw err;
  })).trim();
  const expiresAt = garmin.tokenExpiry(token);
  if (!expiresAt) throw new FrameError("BAD_DATA", "Server liefert kein gültiges Token");
  garminToken = { apiKey, token, expiresAt };
  return token;
}

// hrvHistory: HRV-Verlauf aus dem Cache; zusätzlich geholt werden nur die Vortage, die dort fehlen.
async function requestGarmin({ apiKey }, hrvHistory) {
  const headers = { Authorization: `Bearer ${await bearerToken(apiKey)}` };
  const now = new Date();
  const entries = Object.entries(garmin.urls(now));
  const missing = garmin.missingHrvDays(hrvHistory, now);
  // Einzelne Endpunkte dürfen scheitern (z. B. HRV ohne Uhr mit HRV); dann fehlt nur dieser Wert.
  // Fehlende Vortage holt der nächste Abruf nach, weil sie im Verlauf null bleiben.
  const settle = url => get(url, headers).then(parseOptional);
  try {
    const [daily, past] = await Promise.all([
      Promise.allSettled(entries.map(([, url]) => settle(url))),
      Promise.allSettled(missing.map(date => settle(garmin.hrvUrl(date))))
    ]);
    const all = [...daily, ...past];
    const rejected = all.find(r => r.reason?.code === "KEY_REJECTED");
    if (rejected) throw rejected.reason;
    if (daily.every(r => r.status === "rejected")) throw daily[0].reason;
    const value = r => (r.status === "fulfilled" ? r.value : null);
    const responses = Object.fromEntries(entries.map(([name], i) => [name, value(daily[i])]));
    const fetched = Object.fromEntries(missing.map((date, i) => [date, garmin.hrvOf(value(past[i]))]));
    fetched[garmin.today(now)] = garmin.hrvOf(responses.hrv);
    return garmin.toGarmin(responses, garmin.toHrvHistory(hrvHistory, fetched, now));
  } catch (err) {
    // Ein abgelehntes Token beim nächsten Abruf neu tauschen.
    if (err.code === "KEY_REJECTED") garminToken = null;
    throw err;
  }
}

// Fehler der Zusatzquellen als solche kenntlich machen, damit klar ist, welcher Server streikt.
const labeled = label => async promise => {
  try {
    return await promise;
  } catch (err) {
    // Rohe Fehler (z. B. TypeError bei einer unerwarteten Antwort) gehören ins Log, nicht aufs Display.
    if (!(err instanceof FrameError)) {
      console.error(err);
      throw new FrameError("UNKNOWN", `${label}: unerwartete Antwort, neuer Versuch läuft automatisch`);
    }
    throw fail(err.code, `${label}: ${err.message}`, err.status);
  }
};
const asSports = labeled("Sport-Analytics");
const asAthletept = labeled("AthletePT");
const asGarmin = labeled("Garmin");

// fixture(): Pfad der Fixture, die die Dev-Leiste gewählt hat. athleteptFixture: Antworten von /me/week und /me/plan.
// garminFixture: Antworten von dailySleep, hrv, usersummary/daily und der Aktivitätssuche als
// { sleep, hrv, summary, activities, hrvPast }; die Aktivitäten werden auf die laufende Woche gelegt,
// hrvPast (HRV der 6 Vortage, ältester zuerst) auf die Tage vor heute.
module.exports = function createBackend({ dev, sim, fixture, athleteptFixture, garminFixture }) {
  const live = () => !dev || sim.liveServer;

  async function simulate() {
    await delay(300);
    if (sim.noInternet) throw UNREACHABLE();
    if (sim.keyRejected) throw KEY_REJECTED();
  }

  return {
    // Beim Speichern im Admin-Bereich: Erreichbarkeit und Key prüfen.
    async check(server) {
      if (!live()) return asSports(simulate());
      await asSports(requestSports(server));
    },

    fetchPlan(server) {
      if (!live()) return asSports(simulate().then(() => parsePlan(fs.readFileSync(fixture(), "utf8"))));
      return asSports(requestSports(server).then(parsePlan));
    },

    checkAthletept(server) {
      return asAthletept(live() ? requestAthletept(server) : simulate());
    },

    fetchAthletept(server) {
      if (live()) return asAthletept(requestAthletept(server));
      return asAthletept(simulate().then(() => {
        const { week, plan } = JSON.parse(fs.readFileSync(athleteptFixture, "utf8"));
        return athletept.toTrainingsweek(week, plan);
      }));
    },

    // Prüfen und Abrufen sind dasselbe: Token tauschen und die heutigen Werte holen.
    // Eigener Schalter, damit echtes Garmin auch ohne echten Sport-Analytics-Server geht.
    fetchGarmin(server, hrvHistory) {
      if (!dev || sim.liveGarmin) return asGarmin(requestGarmin(server, hrvHistory));
      return asGarmin(simulate().then(() => {
        const fx = JSON.parse(fs.readFileSync(garminFixture, "utf8"));
        const past = garmin.missingHrvDays(null).map((date, i) => [date, fx.hrvPast?.[i] ?? null]);
        const fetched = Object.fromEntries([...past, [garmin.today(), garmin.hrvOf(fx.hrv)]]);
        const data = garmin.toGarmin(fx, garmin.toHrvHistory(null, fetched));
        return { ...data, activities: garmin.toThisWeek(data.activities) };
      }));
    }
  };
};
