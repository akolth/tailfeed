import { test } from "node:test";
import assert from "node:assert/strict";
import { seed, step } from "../src/smoother.ts";

test("a single wild print is held, not published", () => {
  let s = step(undefined, 1.0, 0);
  s = step(s, 10.0, 60);
  assert.equal(s.status, "held");
  assert.equal(s.spot, 1.0);
  assert.equal(s.collateral, 1.0);
});

test("a big move that holds for 3 updates is accepted", () => {
  let s = step(undefined, 1.0, 0);
  s = step(s, 3.0, 60);
  s = step(s, 3.1, 120);
  s = step(s, 3.05, 180);
  assert.equal(s.status, "confirmed-jump");
  assert.equal(s.spot, 3.05);
  // The EMA lags, so collateral is still valued conservatively.
  assert.ok(s.collateral < 3.05 && s.ema < 3.05);
});

test("a spike that reverts is never accepted", () => {
  let s = step(undefined, 1.0, 0);
  s = step(s, 5.0, 60);
  s = step(s, 1.02, 120);
  assert.equal(s.status, "accepted");
  assert.equal(s.pending, undefined);
  assert.equal(s.spot, 1.02);
});

test("collateral price is min(spot, ema), so a fall is passed through at once", () => {
  let s = step(undefined, 1.0, 0);
  s = step(s, 0.7, 60);
  assert.equal(s.collateral, 0.7);
});

test("a big fall is held for spot but lowers collateral straight away", () => {
  let s = step(undefined, 1.0, 0);
  s = step(s, 0.3, 60);
  assert.equal(s.status, "held");
  assert.equal(s.spot, 1.0);
  assert.equal(s.collateral, 0.3);
});

test("timestamps must move forward", () => {
  const s = step(undefined, 1.0, 100);
  assert.throws(() => step(s, 1.0, 100), /not after/);
});

// Real data: INFINITE main pool, 5-minute closes, 30 Nov 2026 14:00-15:20 UTC (Coingecko API).
// It went ~9x in one candle at 14:15 and kept going: a real pump, not an attack.
const INFINITE = [
  0.0000408, 0.0000444, 0.000018, 0.000156, 0.000167, 0.000131, 0.000185, 0.000207,
  0.000213, 0.000242, 0.000277, 0.000291, 0.000312, 0.000347, 0.000274, 0.000209, 0.00021,
].map((price, i) => ({ ts: 1796046000 + i * 300, price }));

test("INFINITE replay: the 9x candle is held, then accepted once it holds", () => {
  const statuses: string[] = [];
  let s;
  for (const c of INFINITE) { s = step(s, c.price, c.ts); statuses.push(s.status); }
  const at1415 = 3;
  assert.equal(statuses[at1415], "held", "the 14:15 candle must not be published straight away");
  assert.ok(statuses.includes("confirmed-jump"), "a move that holds must eventually be accepted");
});

test("INFINITE replay: the pump is accepted after 3 candles, not 40 minutes", () => {
  let s;
  const statuses: string[] = [];
  for (const c of INFINITE) { s = step(s, c.price, c.ts); statuses.push(s.status); }
  // 14:15 held, 14:20 held, 14:25 confirmed (index 5)
  assert.equal(statuses.indexOf("confirmed-jump"), 5);
});

test("INFINITE replay: collateral value lags the pump, protecting lenders", () => {
  const s = seed(INFINITE)!;
  // Last close is 0.00021; the 30-minute EMA should still sit well below the peak of 0.000347.
  assert.ok(s.ema < 0.000347, `ema ${s.ema}`);
  assert.ok(s.collateral <= s.spot);
});
