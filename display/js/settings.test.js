import test from "node:test";
import assert from "node:assert/strict";
import { bars, stepUp, stepDown } from "./settings.js";

test("bars: dBm → Signalbalken", () => {
  assert.equal(bars(null), 0);
  assert.equal(bars(-90), 0);
  assert.equal(bars(-80), 1);
  assert.equal(bars(-60), 3);
  assert.equal(bars(-52), 4);
});

test("Stepper: Raster und Werte dazwischen", () => {
  assert.equal(stepUp(5), 10);
  assert.equal(stepDown(5), 3);
  assert.equal(stepUp(7), 10);
  assert.equal(stepDown(7), 5);
  assert.equal(stepDown(1), undefined);
  assert.equal(stepUp(600), undefined);
});

test("since: heute nur Uhrzeit, sonst mit Tag", async () => {
  const { since } = await import("./util.js");
  const ref = new Date(2026, 11, 3, 9, 0);
  assert.equal(since(new Date(2026, 11, 3, 7, 5), ref), "07:05");
  assert.equal(since(new Date(2026, 11, 2, 22, 30), ref), "MI 02.12. 22:30");
});
