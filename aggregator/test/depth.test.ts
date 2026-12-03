import { test } from "node:test";
import assert from "node:assert/strict";
import { clmmDepth, constantProductDepth, dlmmDepth, getAccounts } from "../src/depth.ts";
import { aggregate } from "../src/aggregate.ts";

const near = (a: number, b: number, rel = 1e-6) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${a} vs ${b}`);
const tickOf = (sqrtP: number) => Math.floor(Math.log(sqrtP * sqrtP) / Math.log(1.0001));

test("constant-product depth is 1.3% of liquidity for a 5% drop", () => {
  near(constantProductDepth(100_000, 0.05), 50_000 * (1 / Math.sqrt(0.95) - 1));
  near(constantProductDepth(100_000, 0.05), 1298.92, 1e-5);
});

test("full-range concentrated liquidity matches a constant-product pool, both directions", () => {
  // x = 1000 A, y = 4000 B: L = sqrt(xy) = 2000, sqrt(price B per A) = 2.
  const x = 1000, y = 4000, L = Math.sqrt(x * y), s = Math.sqrt(y / x);
  // Selling A until A's price is 5% lower takes y * (1 - sqrt(0.95)) of B out of a constant-product pool.
  near(clmmDepth(L, s, tickOf(s), [], true, 0.05), y * (1 - Math.sqrt(0.95)));
  // Selling B until B's price is 5% lower takes x * (1 - sqrt(0.95)) of A out.
  near(clmmDepth(L, s, tickOf(s), [], false, 0.05), x * (1 - Math.sqrt(0.95)));
});

test("liquidity that ends inside the range stops counting at its tick", () => {
  const L = 2000, s = 2, cur = tickOf(s);
  const edge = cur - 200; // position's lower tick, about 2% below the price
  const out = clmmDepth(L, s, cur, [{ index: edge, net: L }], true, 0.05);
  near(out, L * (s - Math.pow(1.0001, edge / 2)));
  assert.ok(out < clmmDepth(L, s, cur, [], true, 0.05));
});

test("liquidity that starts inside the range is added when crossed", () => {
  const s = 2, cur = tickOf(s);
  const start = cur - 200; // a second position below the price
  const withExtra = clmmDepth(1000, s, cur, [{ index: start, net: -1000 }], true, 0.05);
  assert.ok(withExtra > clmmDepth(1000, s, cur, [], true, 0.05));
});

test("DLMM depth sums the paired token in every bin the sale crosses", () => {
  // 100 bps bins: a 5% drop crosses floor(ln(1/0.95) / ln(1.01)) = 5 bins below the active one.
  const bins = new Map<number, { x: bigint; y: bigint }>();
  for (let id = -10; id <= 10; id++) bins.set(id, { x: 7n, y: 100n });
  assert.equal(dlmmDepth(bins, 0, 100, true, 0.05), 600); // y in bins 0..-5
  assert.equal(dlmmDepth(bins, 0, 100, false, 0.05), 42); // x in bins 0..5
  bins.delete(-3);
  assert.equal(dlmmDepth(bins, 0, 100, true, 0.05), 500);
});

test("aggregate uses measured depth and drops excluded pools", () => {
  const base = { dex: "test", priceUsd: 1, volume24hUsd: 10_000 };
  const f = aggregate("MINT", [
    { ...base, pool: "cp", name: "cp", liquidityUsd: 100_000 },
    { ...base, pool: "cl", name: "cl", liquidityUsd: 100_000, exitDepthUsd: 5_000, depthMethod: "clmm-ticks" },
    { ...base, pool: "curve", name: "curve", liquidityUsd: 50_000, excluded: "pump.fun bonding curve" },
  ]);
  near(f.exitDepthUsd, constantProductDepth(100_000, 0.05) + 5_000, 1e-9);
  assert.equal(f.poolsUsed, 2);
  assert.equal(f.exitDepthMeasuredPct, 50);
  assert.match(f.poolsRejected[0].reason, /bonding curve/);
});

// ---- mainnet RPC throttling: a fake RPC stands in for the network ----
async function withFakeRpc(handler: (n: number) => Response | Promise<Response>, run: () => Promise<void>) {
  const realFetch = globalThis.fetch, realUrl = process.env.MAINNET_RPC_URL;
  process.env.MAINNET_RPC_URL = "http://fake-rpc.test";
  let n = 0;
  globalThis.fetch = (async () => handler(++n)) as typeof fetch;
  try { await run(); } finally {
    globalThis.fetch = realFetch;
    if (realUrl === undefined) delete process.env.MAINNET_RPC_URL; else process.env.MAINNET_RPC_URL = realUrl;
  }
}
const okAccounts = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });

test("a rate-limited mainnet read is retried instead of falling back", async () => {
  await withFakeRpc((n) => (n === 1 ? new Response("slow down", { status: 429 }) : okAccounts()), async () => {
    assert.deepEqual(await getAccounts(["pool"]), [null]);
  });
});

test("mainnet reads are capped at 4 in flight", async () => {
  let inFlight = 0, peak = 0;
  await withFakeRpc(async () => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, 10));
    inFlight--;
    return okAccounts();
  }, async () => {
    await Promise.all(Array.from({ length: 20 }, () => getAccounts(["pool"])));
  });
  assert.equal(peak, 4);
});
