// Pi-Adapter ohne Pi: nmcli und systemctl sind gefälscht, geprüft wird, was der Adapter aufruft und wie er Fehler deutet.
// shortcut: die nmcli-Ausgaben sind nachgebaut, nicht am Pi mitgeschnitten; echtes Funken und hostapd bleiben Handtest (TESTPLAN-PI.md, Abschnitt 5).
const test = require("node:test");
const assert = require("node:assert");
const childProcess = require("child_process");

process.env.FRAME_PIR_PIN = "off";
process.env.FRAME_SENSOR_UART = "off";

// Jeder Test setzt `respond(cmd, args)` → stdout oder { stderr } für einen Fehler.
let calls = [];
let respond = () => "";
childProcess.execFile = (cmd, args, opts, cb) => {
  calls.push([cmd, ...args].join(" "));
  const out = respond(cmd, args);
  setImmediate(() => (out && typeof out === "object" ? cb(Object.assign(new Error("exit 1"), out), "", out.stderr) : cb(null, out ?? "", "")));
};
const createPiAdapter = require("./pi");

// Ein nmcli, das ein WLAN „Heim“ mit Passwort „geheim123“ kennt. `connection up` liefert der Reihe nach `upResults`,
// GENERAL.STATE von wlan0 der Reihe nach `states` (jeweils bleibt der letzte Eintrag).
function fakeNmcli({ saved = null, active = null, upResult = "", upResults = [upResult], states = ["30 (disconnected)"] } = {}) {
  const next = list => (list.length > 1 ? list.shift() : list[0]);
  return (cmd, args) => {
    const a = args.join(" ");
    if (cmd === "systemctl") return "";
    if (a.includes("connection show rahmen-wifi")) {
      if (!saved) return { stderr: "Error: rahmen-wifi - no such connection profile." };
      return a.includes(".psk") ? `${saved.password}\n` : `${saved.ssid}\n`;
    }
    if (a.includes("ACTIVE,SSID,SIGNAL")) return active ? `yes:${active}:70\nno:Nachbar:30\n` : "no:Nachbar:30\n";
    if (a.includes("SSID,SIGNAL,SECURITY")) return "Heim:80:WPA2\nHeim:40:WPA2\nOffen:50:\nFRITZ\\:Box:60:WPA1 WPA2\n:20:WPA2\n";
    if (a.includes("GENERAL.STATE")) return `${next(states)}\n`;
    if (a.includes("connection up")) return next(upResults);
    return "";
  };
}

const adapter = () => createPiAdapter({ port: 8080, sensor: null });

test.beforeEach(() => { calls = []; });

test("scanWifi: doppelte SSIDs zusammengefasst, nach Signal sortiert, „:“ entmaskiert", async () => {
  respond = fakeNmcli();
  assert.deepEqual(await adapter().scanWifi(), [
    { ssid: "Heim", signal: 80, secure: true },
    { ssid: "FRITZ:Box", signal: 60, secure: true },
    { ssid: "Offen", signal: 50, secure: false }
  ]);
});

test("connectWifi: neues WLAN wird angelegt und verbunden", async () => {
  respond = fakeNmcli();
  await adapter().connectWifi({ ssid: "Heim", password: "geheim123" });
  assert.ok(calls.includes("nmcli connection delete rahmen-wifi"));
  assert.ok(calls.some(c => c.startsWith("nmcli connection add") && c.includes("ssid Heim") && c.includes("wifi-sec.psk geheim123")));
  assert.ok(calls.includes("nmcli --wait 30 connection up rahmen-wifi"));
});

test("connectWifi: offenes WLAN ohne Sicherheitsteil", async () => {
  respond = fakeNmcli();
  await adapter().connectWifi({ ssid: "Offen", password: "" });
  assert.ok(!calls.find(c => c.startsWith("nmcli connection add")).includes("wifi-sec"));
});

test("connectWifi: gleiches WLAN schon verbunden → nichts anfassen (kein 30-s-Neuanlegen)", async () => {
  respond = fakeNmcli({ saved: { ssid: "Heim", password: "geheim123" }, active: "Heim" });
  await adapter().connectWifi({ ssid: "Heim", password: "geheim123" });
  assert.ok(!calls.some(c => /connection (add|delete|up)|systemctl/.test(c)), calls.join("\n"));
});

test("connectWifi: gleiches WLAN gespeichert, aber getrennt → nur neu verbinden", async () => {
  respond = fakeNmcli({ saved: { ssid: "Heim", password: "geheim123" } });
  await adapter().connectWifi({ ssid: "Heim", password: "geheim123" });
  assert.ok(!calls.some(c => /connection (add|delete)/.test(c)));
  assert.ok(calls.includes("nmcli --wait 30 connection up rahmen-wifi"));
});

test("connectWifi: nmcli-Fehler werden zu Fehlercodes", async () => {
  const cases = [
    [{ stderr: "Error: Connection activation failed: Secrets were required, but not provided." }, "WIFI_AUTH"],
    [{ stderr: "Error: No network with SSID 'Heim' found." }, "WIFI_NOT_FOUND"],
    [{ stderr: "Error: Connection activation failed: IP configuration could not be reserved." }, "WIFI_FAILED"]
  ];
  for (const [upResult, code] of cases) {
    respond = fakeNmcli({ upResult });
    await assert.rejects(adapter().connectWifi({ ssid: "Heim", password: "geheim123" }), { code });
  }
});

test("connectWifi: Netz direkt nach dem Hotspot noch nicht gesehen → scannen und nochmal", async () => {
  respond = fakeNmcli({ upResults: [{ stderr: "Error: No network with SSID 'Heim' found." }, ""] });
  await adapter().connectWifi({ ssid: "Heim", password: "geheim123" });
  const ups = calls.filter(c => c.includes("connection up"));
  assert.equal(ups.length, 2);
  assert.ok(calls.lastIndexOf(ups[1]) > calls.findIndex(c => c.includes("--rescan yes")));
});

test("connectWifi: falsches Passwort wird nicht wiederholt", async () => {
  respond = fakeNmcli({ upResult: { stderr: "Error: Connection activation failed: Secrets were required, but not provided." } });
  await assert.rejects(adapter().connectWifi({ ssid: "Heim", password: "geheim123" }), { code: "WIFI_AUTH" });
  assert.equal(calls.filter(c => c.includes("connection up")).length, 1);
});

test("connectWifi: wartet, bis wlan0 nach dem Hotspot wieder verfügbar ist", async () => {
  respond = fakeNmcli({ states: ["10 (unmanaged)", "20 (unavailable)", "30 (disconnected)"] });
  await adapter().connectWifi({ ssid: "Heim", password: "geheim123" });
  assert.equal(calls.filter(c => c.includes("GENERAL.STATE")).length, 3);
  assert.ok(calls.findLastIndex(c => c.includes("GENERAL.STATE")) < calls.findIndex(c => c.includes("connection up")));
});

test("connectWifi: zu kurzes Passwort scheitert schon beim Anlegen", async () => {
  const base = fakeNmcli();
  respond = (cmd, args) => (args.includes("add") ? { stderr: "Error: 802-11-wireless-security.psk: property is invalid." } : base(cmd, args));
  await assert.rejects(adapter().connectWifi({ ssid: "Heim", password: "kurz" }), { code: "WIFI_AUTH" });
});

test("startHotspot: nach falschem WLAN-Passwort gleiches Hotspot-Passwort, sonst verbindet das Handy nicht wieder", async t => {
  const fs = require("fs");
  // hostapd.conf nicht ins echte data/ schreiben.
  t.mock.method(fs, "writeFileSync", () => {});
  t.mock.method(fs, "mkdirSync", () => {});
  respond = fakeNmcli({ upResult: { stderr: "Error: Connection activation failed: Secrets were required, but not provided." } });
  const a = adapter();
  const first = await a.startHotspot();
  await a.stopHotspot();
  await assert.rejects(a.connectWifi({ ssid: "Heim", password: "falsch123" }), { code: "WIFI_AUTH" });
  const second = await a.startHotspot();
  assert.deepEqual(second, first);
  assert.match(first.password, /^[a-z2-9]{8}$/);
});

test("startHotspot: Passwort aus der letzten hostapd.conf, auch nach einem Daemon-Neustart", async t => {
  const fs = require("fs");
  t.mock.method(fs, "writeFileSync", () => {});
  t.mock.method(fs, "mkdirSync", () => {});
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...rest) =>
    (String(file).endsWith("hostapd.conf") ? "interface=wlan0\nwpa_passphrase=abcd2345\n" : readFileSync(file, ...rest)));
  respond = fakeNmcli();
  assert.equal((await adapter().startHotspot()).password, "abcd2345");
});

test("connectWifi: Netz nicht in der Liste → als verstecktes Netz anlegen", async () => {
  respond = fakeNmcli();
  const a = adapter();
  await a.scanWifi();
  await a.connectWifi({ ssid: "Heim", password: "geheim123" });
  assert.ok(!calls.find(c => c.startsWith("nmcli connection add")).includes("hidden"));
  calls = [];
  await a.connectWifi({ ssid: "Versteckt", password: "geheim123" });
  assert.ok(calls.find(c => c.startsWith("nmcli connection add")).includes("802-11-wireless.hidden yes"));
});

test("status: verbundenes WLAN und Signal in dBm", async () => {
  respond = fakeNmcli({ saved: { ssid: "Heim", password: "geheim123" }, active: "Heim" });
  const a = adapter();
  await a.connectWifi({ ssid: "Heim", password: "geheim123" });
  assert.equal(a.status().wifi, "Heim");
  assert.equal(a.status().signal, -65);
});
