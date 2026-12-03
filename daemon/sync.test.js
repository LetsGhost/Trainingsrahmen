// node --test daemon/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createSync } = require("./sync");

test("Garmin-Erholung nur vom heutigen Abruf", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rahmen-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "cache"));
  const write = (name, entry) => fs.writeFileSync(path.join(dir, "cache", `${name}.json`), JSON.stringify(entry));
  const plan = { trainingsweek: [], recovery: { score: 50 } };
  write("plan", { fetchedAt: Date.now(), data: plan });

  const load = () => createSync({ backend: {}, weather: {}, config: { server: { url: "u" }, garmin: { apiKey: "k" } }, dataDir: dir, isOnline: () => false }).plan();

  write("garmin", { fetchedAt: Date.now(), data: { recovery: { hrv: 60 } } });
  assert.deepEqual(load().recovery, { score: 50, hrv: 60 });

  write("garmin", { fetchedAt: Date.now() - 36 * 3600 * 1000, data: { recovery: { hrv: 60 } } });
  assert.deepEqual(load().recovery, { score: 50 });
});

function setup(t, config, backend = {}) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rahmen-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "cache"));
  const write = (name, entry) => fs.writeFileSync(path.join(dir, "cache", `${name}.json`), JSON.stringify(entry));
  return { write, load: () => createSync({ backend, weather: {}, config, dataDir: dir, isOnline: () => false }) };
}

test("Plan der Vorwoche und Wetter von gestern erscheinen nicht", t => {
  const { write, load } = setup(t, { server: { url: "u" } });
  const week = { fetchedAt: Date.now() - 8 * 86400 * 1000, data: { trainingsweek: [] } };
  write("plan", week);
  write("weather", { fetchedAt: week.fetchedAt, data: { temp: 3 } });
  assert.equal(load().plan(), null);
  assert.equal(load().weather(), null);
  write("plan", { ...week, fetchedAt: Date.now() });
  assert.deepEqual(load().plan(), { trainingsweek: [] });
});

test("Ohne Sport-Analytics-Server zählt sein Cache nicht", t => {
  const { write, load } = setup(t, {});
  write("plan", { fetchedAt: Date.now(), data: { trainingsweek: [] } });
  assert.equal(load().plan(), null);
});

test("forget löscht Stand und Cache", t => {
  const { write, load } = setup(t, { garmin: { apiKey: "k" } });
  write("garmin", { fetchedAt: Date.now(), data: { recovery: { hrv: 60 } } });
  load().forget("garmin");
  assert.equal(load().status().garminAt, null);
});

test("Sync während eines laufenden Abrufs wird nachgeholt", async t => {
  let calls = 0, release;
  const backend = { fetchPlan: () => { calls++; return calls === 1 ? new Promise(r => { release = r; }) : { trainingsweek: [] }; } };
  const { load } = setup(t, { server: { url: "u" } }, backend);
  const sync = load();
  const first = sync.syncPlan();
  sync.syncPlan();
  release({ trainingsweek: [] });
  await first;
  assert.equal(calls, 2);
});
