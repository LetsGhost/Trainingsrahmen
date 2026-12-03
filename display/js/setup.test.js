import test from "node:test";
import assert from "node:assert/strict";
import { renderSetup } from "./setup.js";

test("Schritt 2 zeigt auch das Hotspot-Passwort, falls das Handy den Hotspot verlassen hat", () => {
  const html = renderSetup({ setup: "SETUP_ACCOUNT", hotspot: { ssid: "Rahmen-199E", password: "abcd2345" }, portalUrl: "http://10.42.0.1/setup" });
  assert.match(html, /Rahmen-199E/);
  assert.match(html, /abcd2345/);
});

test("Jeder Schritt hat einen Ausweg per Halten, nur das Verbinden nicht", () => {
  const admin = renderSetup({ setup: "SETUP_ADMIN", adminUrl: "http://192.168.1.5:8080/admin" });
  assert.match(admin, /data-hold="wifi-reset"/);
  assert.match(admin, /data-hold="factory"/);
  assert.match(renderSetup({ setup: "SETUP_HOTSPOT", restorable: true }), /data-hold="wifi-restore"/);
  assert.doesNotMatch(renderSetup({ setup: "SETUP_HOTSPOT", connecting: true }), /data-hold/);
});

test("Schritt 1 nennt die Portal-Adresse, falls sich nichts öffnet", () => {
  const html = renderSetup({ setup: "SETUP_HOTSPOT", hotspot: { ssid: "Rahmen-199E", password: "abcd2345" }, portalUrl: "http://10.42.0.1/setup" });
  assert.match(html, /10\.42\.0\.1\/setup/);
});
