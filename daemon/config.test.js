// node --test daemon/
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

test("config: kaputte config.json → .bak, fehlende → Werkseinstellung", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rahmen-config-"));
  process.env.FRAME_DATA = dir;
  delete require.cache[require.resolve("./config")];
  const store = require("./config");
  t.after(() => {
    delete process.env.FRAME_DATA;
    delete require.cache[require.resolve("./config")];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "config.json");

  store.save({ ...store.load(), wifi: { ssid: "Heim", password: "geheim123" } });
  assert.equal(JSON.parse(fs.readFileSync(file + ".bak", "utf8")).wifi.ssid, "Heim");

  fs.writeFileSync(file, "{ halb");
  assert.equal(store.load().wifi.ssid, "Heim");

  fs.rmSync(file);
  assert.equal(store.load().wifi, null);
});
