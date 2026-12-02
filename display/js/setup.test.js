import test from "node:test";
import assert from "node:assert/strict";
import { renderSetup } from "./setup.js";

test("Schritt 2 zeigt auch das Hotspot-Passwort, falls das Handy den Hotspot verlassen hat", () => {
  const html = renderSetup({ setup: "SETUP_ACCOUNT", hotspot: { ssid: "Rahmen-199E", password: "abcd2345" }, portalUrl: "http://10.42.0.1/setup" });
  assert.match(html, /Rahmen-199E/);
  assert.match(html, /abcd2345/);
});
