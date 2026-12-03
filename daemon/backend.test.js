// node --test daemon/
const test = require("node:test");
const assert = require("node:assert");
const createBackend = require("./backend");

const backend = createBackend({ dev: false, sim: {} });
const token = `h.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 86400 })).toString("base64url")}.s`;

// Antwort je URL: route(url) → [status, body].
const mockFetch = (t, route) => t.mock.method(globalThis, "fetch", async url => {
  const [status, body] = route(String(url));
  return new Response(status === 204 ? null : body, { status });
});

// Das Garmin-Token wird modulweit gecacht, daher pro Fall ein eigener Key.
test("Garmin: HRV 404 lässt die übrigen Werte stehen", async t => {
  mockFetch(t, url => (url.includes("/token") ? [200, token]
    : url.includes("/hrv/") ? [404, ""]
    : url.includes("usersummary") ? [200, JSON.stringify({ bodyBatteryAtWakeTime: 80 })]
    : [204]));
  const data = await backend.fetchGarmin({ apiKey: "k1" });
  assert.equal(data.recovery.score, 80);
  assert.equal(data.recovery.hrv, undefined);
});

test("Garmin: alle Tagesendpunkte scheitern → Fehler", async t => {
  mockFetch(t, url => (url.includes("/token") ? [200, token] : [500, ""]));
  await assert.rejects(backend.fetchGarmin({ apiKey: "k2" }), { code: "SERVER_BUSY" });
});

test("Garmin: Token-Tausch 400 → KEY_REJECTED", async t => {
  mockFetch(t, () => [400, ""]);
  await assert.rejects(backend.fetchGarmin({ apiKey: "k3" }), err => err.code === "KEY_REJECTED" && /Garmin Connect/.test(err.message));
});

test("AthletePT: /me/plan 404 → Woche ohne Plan", async t => {
  mockFetch(t, url => (url.endsWith("/me/plan") ? [404, ""] : [200, JSON.stringify({ days: [], activities: ["Laufen"] })]));
  const data = await backend.fetchAthletept({ url: "https://a.example", apiKey: "x" });
  assert.equal(data.trainingsweek[0].training[0].type, "running");
});

test("Sport-Analytics: Fehler nennen die Quelle", async t => {
  mockFetch(t, () => [401, ""]);
  await assert.rejects(backend.fetchPlan({ url: "https://s.example", apiKey: "x" }), { code: "KEY_REJECTED", message: /^Sport-Analytics: / });
});
