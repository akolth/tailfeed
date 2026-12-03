// Exit depth measured from each pool's onchain state on Solana mainnet.
//
// The constant-product formula is exact for pools like pumpswap or Raydium AMM/CPMM: selling until
// the price is 5% lower always takes the same share of a balanced pool. Concentrated-liquidity pools
// (Meteora DLMM, Orca Whirlpools, Raydium CLMM) hold liquidity unevenly around the price, so for those
// we read the pool and walk its liquidity down to a 5% lower price:
//   - DLMM: sum the paired token held in each price bin the sale would cross.
//   - Whirlpool / Raydium CLMM: walk the active liquidity across initialised ticks.
// The pool account's owner program decides which decoder runs, not the DEX label.
//
// Depth is the USD value of the paired token the sale would take out of the pool.

import { PublicKey } from "@solana/web3.js";

export const PROGRAMS = {
  dlmm: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
  whirlpool: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  raydiumClmm: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  pumpCurve: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
} as const;

export type DepthMethod = "constant-product" | "dlmm-bins" | "clmm-ticks";
export type PoolDepth = { exitDepthUsd: number; method: DepthMethod; detail?: string };

// ---------- pure math (unit-tested) ----------

/** Constant-product pool: USD of the token that can be sold before its price falls by `drop`. */
export const constantProductDepth = (liquidityUsd: number, drop: number) => (liquidityUsd / 2) * (1 / Math.sqrt(1 - drop) - 1);

/**
 * DLMM: price of bin `id` is (1 + binStep/10000)^id, in Y per X. Selling X moves the active bin down and
 * takes Y out of bins active, active-1, ...; selling Y moves it up and takes X. Returns raw units of the
 * paired token taken out before the price of the sold token falls by `drop`.
 */
export function dlmmDepth(bins: Map<number, { x: bigint; y: bigint }>, activeId: number, binStep: number, sellingX: boolean, drop: number) {
  const k = Math.floor(Math.log(1 / (1 - drop)) / Math.log(1 + binStep / 10_000));
  let out = 0n;
  for (let i = 0; i <= k; i++) {
    const b = bins.get(sellingX ? activeId - i : activeId + i);
    if (b) out += sellingX ? b.y : b.x;
  }
  return Number(out);
}

/**
 * Concentrated liquidity (Whirlpool, Raydium CLMM). sqrtPrice is sqrt(raw B per raw A). Selling A moves the
 * price down: B out = L * (s0 - s1), and crossing tick i downward subtracts its liquidityNet. Selling B moves
 * it up: A out = L * (1/s0 - 1/s1), and crossing tick i upward adds liquidityNet. Returns raw units out.
 */
export function clmmDepth(
  liquidity: number, sqrtPrice: number, tickCurrent: number, ticks: { index: number; net: number }[], sellingA: boolean, drop: number,
) {
  const sqrtAt = (i: number) => Math.pow(1.0001, i / 2);
  let L = liquidity, s = sqrtPrice, out = 0;
  if (sellingA) {
    const target = sqrtPrice * Math.sqrt(1 - drop);
    for (const t of ticks.filter((t) => t.index <= tickCurrent).sort((a, b) => b.index - a.index)) {
      const st = sqrtAt(t.index);
      if (st <= target) break;
      out += L * (s - st);
      s = st;
      L -= t.net;
      if (L < 0) L = 0;
    }
    out += L * (s - target);
  } else {
    const target = sqrtPrice / Math.sqrt(1 - drop);
    for (const t of ticks.filter((t) => t.index > tickCurrent).sort((a, b) => a.index - b.index)) {
      const st = sqrtAt(t.index);
      if (st >= target) break;
      out += L * (1 / s - 1 / st);
      s = st;
      L += t.net;
      if (L < 0) L = 0;
    }
    out += L * (1 / s - 1 / target);
  }
  return out;
}

// ---------- byte helpers ----------
const u128 = (b: Buffer, o: number) => b.readBigUInt64LE(o) + (b.readBigUInt64LE(o + 8) << 64n);
const i128 = (b: Buffer, o: number) => BigInt.asIntN(128, u128(b, o));
const key = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32)).toBase58();
const Q64 = 2 ** 64;

// ---------- RPC ----------
export function mainnetRpc() {
  return process.env.MAINNET_RPC_URL || "";
}
// A fresh process has no cached pool shapes, so its first round reads every feed's pools at once.
// Unthrottled, that burst got rate-limited (429) and the round fell back to the formula, reading
// low. So: at most RPC_CONCURRENCY requests in flight, and 429s and 5xx retried with backoff.
const RPC_CONCURRENCY = Number(process.env.MAINNET_RPC_CONCURRENCY ?? 4);
const RETRIES = 3;
const RETRY_BASE_MS = Number(process.env.MAINNET_RPC_RETRY_MS ?? 400);
let inFlight = 0;
const waiting: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (inFlight >= RPC_CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
  inFlight++;
  try {
    return await work();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc(method: string, params: unknown[]) {
  for (let attempt = 0; ; attempt++) {
    const res = await slot(() => fetch(mainnetRpc(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(20_000),
    }));
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < RETRIES) {
      // honour Retry-After when the provider sends it, else back off 400 ms, 1.2 s, 3.6 s
      const after = Number(res.headers.get("retry-after"));
      await sleep(after > 0 ? Math.min(after, 10) * 1000 : RETRY_BASE_MS * 3 ** attempt);
      continue;
    }
    if (!res.ok) throw new Error(`mainnet RPC ${res.status}`);
    const j = (await res.json()) as any;
    if (j.error) throw new Error(`mainnet RPC: ${j.error.message}`);
    return j.result;
  }
}
export async function getAccounts(keys: string[]): Promise<({ owner: string; data: Buffer } | null)[]> {
  const out: ({ owner: string; data: Buffer } | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc("getMultipleAccounts", [keys.slice(i, i + 100), { encoding: "base64", commitment: "confirmed" }]);
    for (const v of r.value) out.push(v ? { owner: v.owner, data: Buffer.from(v.data[0], "base64") } : null);
  }
  return out;
}
const decimalsCache = new Map<string, number>();
async function decimals(mints: string[]) {
  const missing = mints.filter((m) => !decimalsCache.has(m));
  if (missing.length) (await getAccounts(missing)).forEach((a, i) => a && decimalsCache.set(missing[i], a.data.readUInt8(44)));
  return mints.map((m) => decimalsCache.get(m) ?? NaN);
}

// ---------- Meteora DLMM ----------
// LbPair: 8 disc, 32 static params, 32 variable params, bump(1), bin_step_seed(2), pair_type(1),
// active_id i32 @76, bin_step u16 @80, ..., token_x_mint @88, token_y_mint @120.
// BinArray: 8 disc, index i64 @8, version u8, 7 pad, lb_pair @24, 70 bins of 144 bytes from @56
// (amount_x u64, amount_y u64, then price and accounting fields).
const BINS_PER_ARRAY = 70n;
const binArrayIndex = (id: number) => {
  const i = BigInt(id);
  return i >= 0n ? i / BINS_PER_ARRAY : (i - (BINS_PER_ARRAY - 1n)) / BINS_PER_ARRAY;
};
const binArrayPda = (pair: PublicKey, index: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(index);
  return PublicKey.findProgramAddressSync([Buffer.from("bin_array"), pair.toBuffer(), b], new PublicKey(PROGRAMS.dlmm))[0];
};

export function decodeLbPair(d: Buffer) {
  return { activeId: d.readInt32LE(76), binStep: d.readUInt16LE(80), mintX: key(d, 88), mintY: key(d, 120) };
}

async function dlmmPool(address: string, data: Buffer, mint: string, pairedPriceUsd: number, drop: number): Promise<PoolDepth> {
  const p = decodeLbPair(data);
  const sellingX = p.mintX === mint;
  if (!sellingX && p.mintY !== mint) throw new Error("token not in pair");
  const k = Math.floor(Math.log(1 / (1 - drop)) / Math.log(1 + p.binStep / 10_000));
  const lo = sellingX ? p.activeId - k : p.activeId, hi = sellingX ? p.activeId : p.activeId + k;
  const pair = new PublicKey(address);
  const idx: bigint[] = [];
  for (let i = binArrayIndex(lo); i <= binArrayIndex(hi); i++) idx.push(i);
  const arrays = await getAccounts(idx.map((i) => binArrayPda(pair, i).toBase58()));
  const bins = new Map<number, { x: bigint; y: bigint }>();
  arrays.forEach((a, j) => {
    if (!a) return; // no bin array means no liquidity in that range
    const start = Number(idx[j] * BINS_PER_ARRAY);
    for (let n = 0; n < 70; n++) {
      const o = 56 + n * 144;
      bins.set(start + n, { x: a.data.readBigUInt64LE(o), y: a.data.readBigUInt64LE(o + 8) });
    }
  });
  const [, decPaired] = await decimals(sellingX ? [p.mintX, p.mintY] : [p.mintY, p.mintX]);
  const raw = dlmmDepth(bins, p.activeId, p.binStep, sellingX, drop);
  return { exitDepthUsd: (raw / 10 ** decPaired) * pairedPriceUsd, method: "dlmm-bins", detail: `bin step ${p.binStep} bps, ${k + 1} bins` };
}

// ---------- Orca Whirlpool ----------
// Whirlpool: tick_spacing u16 @41, liquidity u128 @49, sqrt_price u128 @65, tick_current_index i32 @81,
// token_mint_a @101, token_mint_b @181.
// Fixed TickArray (9988 bytes): 8 disc, start_tick_index i32 @8, 88 ticks of 113 bytes from @12
// (initialized u8, liquidity_net i128, ...).
const WP_TICKS = 88;
export function decodeWhirlpool(d: Buffer) {
  return {
    tickSpacing: d.readUInt16LE(41), liquidity: Number(u128(d, 49)), sqrtPrice: Number(u128(d, 65)) / Q64,
    tickCurrent: d.readInt32LE(81), mintA: key(d, 101), mintB: key(d, 181),
  };
}
const wpTickArrayPda = (pool: PublicKey, start: number) =>
  PublicKey.findProgramAddressSync([Buffer.from("tick_array"), pool.toBuffer(), Buffer.from(String(start))], new PublicKey(PROGRAMS.whirlpool))[0];

function decodeWhirlpoolTicks(d: Buffer, spacing: number) {
  const ticks: { index: number; net: number }[] = [];
  const start = d.readInt32LE(8);
  if (d.length === 9988) {
    for (let n = 0; n < WP_TICKS; n++) {
      const o = 12 + n * 113;
      if (d.readUInt8(o)) ticks.push({ index: start + n * spacing, net: Number(i128(d, o + 1)) });
    }
    return ticks;
  }
  // Dynamic tick array: 8 disc, start i32 @8, whirlpool @12, tick_bitmap u128 @44, then for each of the 88
  // ticks a tag byte (0 = empty) followed, when set, by 112 bytes of tick data (liquidity_net first).
  let o = 60;
  for (let n = 0; n < WP_TICKS; n++) {
    const tag = d.readUInt8(o);
    o += 1;
    if (tag) {
      ticks.push({ index: start + n * spacing, net: Number(i128(d, o)) });
      o += 112;
    }
  }
  return ticks;
}

// ---------- Raydium CLMM ----------
// PoolState: token_mint_0 @73, token_mint_1 @105, mint_decimals_0 @233, mint_decimals_1 @234,
// tick_spacing u16 @235, liquidity u128 @237, sqrt_price_x64 u128 @253, tick_current i32 @269.
// TickArrayState: 8 disc, pool_id @8, start_tick_index i32 @40, 60 ticks of 168 bytes from @44
// (tick i32, liquidity_net i128, liquidity_gross u128, ...).
const RAY_TICKS = 60;
export function decodeRaydiumClmm(d: Buffer) {
  return {
    mintA: key(d, 73), mintB: key(d, 105), decA: d.readUInt8(233), decB: d.readUInt8(234), tickSpacing: d.readUInt16LE(235),
    liquidity: Number(u128(d, 237)), sqrtPrice: Number(u128(d, 253)) / Q64, tickCurrent: d.readInt32LE(269),
  };
}
const rayTickArrayPda = (pool: PublicKey, start: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(start);
  return PublicKey.findProgramAddressSync([Buffer.from("tick_array"), pool.toBuffer(), b], new PublicKey(PROGRAMS.raydiumClmm))[0];
};
function decodeRaydiumTicks(d: Buffer) {
  const ticks: { index: number; net: number }[] = [];
  for (let n = 0; n < RAY_TICKS; n++) {
    const o = 44 + n * 168;
    const gross = u128(d, o + 20);
    if (gross > 0n) ticks.push({ index: d.readInt32LE(o), net: Number(i128(d, o + 4)) });
  }
  return ticks;
}

// ---------- shared CLMM path ----------
async function clmmPool(
  kind: "whirlpool" | "raydium", address: string, data: Buffer, mint: string, pairedPriceUsd: number, drop: number,
): Promise<PoolDepth> {
  const p = kind === "whirlpool" ? { ...decodeWhirlpool(data), decA: NaN, decB: NaN } : decodeRaydiumClmm(data);
  const sellingA = p.mintA === mint;
  if (!sellingA && p.mintB !== mint) throw new Error("token not in pool");
  // sanity: the decoded current tick must agree with the decoded sqrt price
  if (Math.abs(Math.log(p.sqrtPrice ** 2) / Math.log(1.0001) - p.tickCurrent) > 2) throw new Error("pool decode mismatch");

  const perArray = p.tickSpacing * (kind === "whirlpool" ? WP_TICKS : RAY_TICKS);
  const span = Math.ceil(Math.log(1 / (1 - drop)) / Math.log(1.0001));
  const lo = sellingA ? p.tickCurrent - span : p.tickCurrent, hi = sellingA ? p.tickCurrent : p.tickCurrent + span;
  const starts: number[] = [];
  for (let s = Math.floor(lo / perArray) * perArray; s <= hi; s += perArray) starts.push(s);
  const pool = new PublicKey(address);
  const pdas = starts.map((s) => (kind === "whirlpool" ? wpTickArrayPda(pool, s) : rayTickArrayPda(pool, s)).toBase58());
  const arrays = await getAccounts(pdas);
  const ticks = arrays.flatMap((a) => (!a ? [] : kind === "whirlpool" ? decodeWhirlpoolTicks(a.data, p.tickSpacing) : decodeRaydiumTicks(a.data)));

  const [decA, decB] = kind === "whirlpool" ? await decimals([p.mintA, p.mintB]) : [p.decA, p.decB];
  const raw = clmmDepth(p.liquidity, p.sqrtPrice, p.tickCurrent, ticks, sellingA, drop);
  const decPaired = sellingA ? decB : decA;
  return { exitDepthUsd: (raw / 10 ** decPaired) * pairedPriceUsd, method: "clmm-ticks", detail: `tick spacing ${p.tickSpacing}, ${ticks.length} ticks in range` };
}

// ---------- entry point ----------

export type DepthInput = { pool: string; liquidityUsd: number; pairedPriceUsd: number };

/**
 * Measure exit depth for each pool of `mint`. Pools owned by a concentrated-liquidity program are read
 * from mainnet; everything else, and any pool that fails to decode, uses the constant-product formula.
 * Returns a map from pool address to depth. Pools owned by the pump.fun bonding-curve program are
 * returned with depth 0 and should be excluded.
 */
export async function measureDepths(mint: string, pools: DepthInput[], drop: number): Promise<Map<string, PoolDepth & { excluded?: string }>> {
  const out = new Map<string, PoolDepth & { excluded?: string }>();
  const cp = (p: DepthInput, detail?: string): PoolDepth => ({ exitDepthUsd: constantProductDepth(p.liquidityUsd, drop), method: "constant-product", detail });
  if (!mainnetRpc()) {
    for (const p of pools) out.set(p.pool, cp(p, "no MAINNET_RPC_URL"));
    return out;
  }
  const accounts = await getAccounts(pools.map((p) => p.pool));
  await Promise.all(pools.map(async (p, i) => {
    const a = accounts[i];
    try {
      if (!a) out.set(p.pool, cp(p, "pool account not found"));
      else if (a.owner === PROGRAMS.pumpCurve) out.set(p.pool, { exitDepthUsd: 0, method: "constant-product", excluded: "pump.fun bonding curve: not a market you can exit through" });
      else if (a.owner === PROGRAMS.dlmm) out.set(p.pool, await dlmmPool(p.pool, a.data, mint, p.pairedPriceUsd, drop));
      else if (a.owner === PROGRAMS.whirlpool) out.set(p.pool, await clmmPool("whirlpool", p.pool, a.data, mint, p.pairedPriceUsd, drop));
      else if (a.owner === PROGRAMS.raydiumClmm) out.set(p.pool, await clmmPool("raydium", p.pool, a.data, mint, p.pairedPriceUsd, drop));
      else out.set(p.pool, cp(p));
    } catch (e) {
      out.set(p.pool, cp(p, `fallback: ${(e as Error).message}`));
    }
  }));
  return out;
}

// ---------- applying it to a token's pools, with a cache ----------

// Pool shapes change slowly; pool sizes can change fast. So each measurement is stored as depth per
// dollar of liquidity and re-applied to the pool's current Coingecko liquidity every update, and the
// shape is re-measured every DEPTH_TTL_SEC (default 10 min). This keeps mainnet RPC use small.
const TTL_MS = Number(process.env.DEPTH_TTL_SEC ?? 600) * 1000;
const shapeCache = new Map<string, { at: number; ratio: number; method: DepthMethod; excluded?: string }>();

type PoolLike = { pool: string; liquidityUsd: number; volume24hUsd?: number; pairedPriceUsd?: number; exitDepthUsd?: number; depthMethod?: string; excluded?: string };

/** Return the pools with exitDepthUsd / depthMethod / excluded set. Never throws: on failure, pools keep the formula. */
export async function withMeasuredDepth<T extends PoolLike>(
  mint: string, pools: T[], drop: number, minLiquidityUsd = 5_000, minVolume24hUsd = 100,
): Promise<T[]> {
  const now = Date.now();
  // Only pools the aggregator could use are worth an RPC read.
  const stale = pools.filter((p) => p.liquidityUsd >= minLiquidityUsd && (p.volume24hUsd ?? Infinity) >= minVolume24hUsd && (p.pairedPriceUsd ?? 0) > 0)
    .filter((p) => !(shapeCache.get(p.pool) && now - shapeCache.get(p.pool)!.at < TTL_MS));
  if (stale.length) {
    try {
      const measured = await measureDepths(mint, stale.map((p) => ({ pool: p.pool, liquidityUsd: p.liquidityUsd, pairedPriceUsd: p.pairedPriceUsd! })), drop);
      const failed = [...measured.values()].filter((m) => m.detail?.startsWith("fallback")).length;
      if (failed) console.warn(`depth: ${failed} pool(s) of ${mint.slice(0, 6)}… fell back to the formula this round`);
      for (const p of stale) {
        const m = measured.get(p.pool);
        // fallbacks are not cached, so a failed read is retried next round
        if (m && (m.method !== "constant-product" || m.excluded || !m.detail)) {
          // a sale can't take out more than the pool holds, hence the cap at 1
          const ratio = p.liquidityUsd > 0 ? Math.min(1, m.exitDepthUsd / p.liquidityUsd) : 0;
          shapeCache.set(p.pool, { at: now, ratio, method: m.method, excluded: m.excluded });
        }
      }
    } catch (e) {
      // mainnet RPC down: pools without a cached shape use the formula this round
      console.warn(`depth: mainnet read failed for ${mint.slice(0, 6)}…, using the formula: ${String((e as Error).message).replace(/https?:\/\/\S+/g, "<rpc>").slice(0, 120)}`);
    }
  }
  return pools.map((p) => {
    const c = shapeCache.get(p.pool);
    if (!c) return p;
    if (c.excluded) return { ...p, excluded: c.excluded };
    return { ...p, exitDepthUsd: c.ratio * p.liquidityUsd, depthMethod: c.method };
  });
}
