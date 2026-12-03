// node --test daemon/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createUpdater } = require("./updater");

test("Updater: vor dem Booten „läuft“ → abgebrochen, laufendes Update bleibt", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rahmen-update-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "update.json");
  const make = () => createUpdater({ dev: true, rootDir: __dirname, baseDir: dir, dataDir: dir, config: { update: {} }, port: 0 });

  fs.writeFileSync(file, JSON.stringify({ state: "running", message: "Lade Update", at: Date.now() }));
  assert.equal(make().status().lastRun.state, "running");

  fs.writeFileSync(file, JSON.stringify({ state: "running", message: "Lade Update", at: 1000 }));
  assert.deepEqual([make().status().lastRun.state, make().status().lastRun.message], ["failed", "Update durch Neustart abgebrochen"]);
});
