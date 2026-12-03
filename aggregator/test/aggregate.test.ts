import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregate } from "../src/aggregate.ts";

const pool = (name: string, priceUsd: number, liquidityUsd: number, volume24hUsd = 10_000) => ({
  pool: name, dex: "test", name, priceUsd, liquidityUsd, volume24hUsd,
});

test("thin pool far from the market cannot move the price", () => {
  const f = aggregate("MINT", [
    pool("deep-a", 1.0, 500_000),
    pool("deep-b", 1.01, 300_000),
    pool("thin-pumped", 3.0, 6_000),
  ]);
  assert.ok(Math.abs(f.priceUsd - 1.0) < 0.02, `price ${f.priceUsd}`);
  assert.equal(f.poolsUsed, 2);
  assert.match(f.poolsRejected[0].reason, /off median/);
});

test("pools below the liquidity floor are ignored", () => {
  const f = aggregate("MINT", [pool("deep", 1.0, 100_000), pool("dust", 50, 10)]);
  assert.equal(f.poolsUsed, 1);
  assert.match(f.poolsRejected[0].reason, /below floor/);
});

test("stale pools with no recent trading are ignored", () => {
  const f = aggregate("MINT", [pool("live", 1.0, 100_000), pool("idle", 0.5, 80_000, 0)]);
  assert.equal(f.priceUsd, 1.0);
  assert.match(f.poolsRejected[0].reason, /stale/);
});

test("price is liquidity-weighted, not a simple average", () => {
  const f = aggregate("MINT", [pool("big", 1.0, 900_000), pool("small", 1.015, 100_000)]);
  assert.equal(f.priceUsd, 1.0);
});

test("single-pool token still gets a feed", () => {
  const f = aggregate("MINT", [pool("only", 0.0004, 60_000)]);
  assert.equal(f.priceUsd, 0.0004);
  assert.equal(f.poolSpreadPct, 0);
});

test("exit depth matches the constant-product formula", () => {
  // $60k pool: $30k on the token side; a 5% drop needs 30k * (1/sqrt(0.95) - 1) ≈ $779
  const f = aggregate("MINT", [pool("only", 1, 60_000)]);
  assert.ok(Math.abs(f.exitDepthUsd - 779.4) < 1, `exit depth ${f.exitDepthUsd}`);
});

test("no usable pools throws instead of publishing a bad price", () => {
  assert.throws(() => aggregate("MINT", [pool("dust", 1, 100)]), /No pools/);
});
