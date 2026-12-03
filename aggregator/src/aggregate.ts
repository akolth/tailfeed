// Tailfeed aggregator prototype.
// Turns every Solana pool Coingecko knows for a token into one manipulation-resistant
// price, a confidence band and an "exit depth" (USD sellable before a 5% price drop).
//
// Run:  node aggregator/src/aggregate.ts <solana-mint> [--json]
// With COINGECKO_API_KEY set it uses the Coingecko Pro API (required for the hackathon);
// without it, it falls back to the public onchain API for quick prototyping.

type PoolQuote = {
  pool: string;
  dex: string;
  name: string;
  priceUsd: number;
  liquidityUsd: number;
  volume24hUsd: number;
  /** USD price of the other token in the pool, used to value measured depth. */
  pairedPriceUsd?: number;
  /** Set by withMeasuredDepth (depth.ts); otherwise the constant-product formula is used. */
  exitDepthUsd?: number;
  depthMethod?: string;
  /** Set when the pool must not be used at all (for example a dead bonding curve). */
  excluded?: string;
};

export type FeedResult = {
  mint: string;
  priceUsd: number;
  confidenceUsd: number;
  liquidityUsd: number;
  exitDepthUsd: number;
  exitDepthDropPct: number;
  /** Share of the used pools' liquidity whose exit depth was measured from pool state, not the formula. */
  exitDepthMeasuredPct: number;
  poolsUsed: number;
  poolsRejected: { pool: string; name: string; reason: string }[];
  naiveTopVolumePriceUsd: number | null;
  poolSpreadPct: number;
  computedAt: string;
  source: string;
};

const CONFIG = {
  minLiquidityUsd: Number(process.env.MIN_LIQUIDITY_USD ?? 5_000),
  minVolume24hUsd: Number(process.env.MIN_VOLUME_24H_USD ?? 100),
  minBandPct: 0.02, // never reject pools within 2% of the median
  madMultiplier: 4, // otherwise reject beyond 4x median absolute deviation
  exitDropPct: 0.05,
};

export function apiBase(): { url: string; headers: Record<string, string>; source: string } {
  const key = process.env.COINGECKO_API_KEY;
  if (key) {
    return {
      url: "https://pro-api.coingecko.com/api/v3/onchain",
      headers: { accept: "application/json", "x-cg-pro-api-key": key },
      source: "Coingecko API (Pro)",
    };
  }
  return {
    url: "https://api.geckoterminal.com/api/v2",
    headers: { accept: "application/json" },
    source: "Coingecko onchain public API (prototype mode, set COINGECKO_API_KEY)",
  };
}

// 5-minute closes for one pool, priced in the given token, oldest first.
export async function fetchCloses(pool: string, mint: string, bars = 72): Promise<{ ts: number; price: number }[]> {
  const { url, headers } = apiBase();
  const res = await fetch(`${url}/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5&limit=${bars}&token=${mint}&currency=usd`, { headers, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Coingecko ${res.status} on OHLCV`);
  const body = (await res.json()) as any;
  return (body.data?.attributes?.ohlcv_list ?? [])
    .map(([ts, , , , close]: number[]) => ({ ts, price: close }))
    .filter((c: { price: number }) => c.price > 0)
    .sort((a: { ts: number }, b: { ts: number }) => a.ts - b.ts);
}

// Coingecko returns up to 20 pools per page; keep paging until a short page or `pages` is hit.
export async function fetchPools(mint: string, pages = 5): Promise<PoolQuote[]> {
  const { url, headers } = apiBase();
  const out: PoolQuote[] = [];
  for (let page = 1; page <= pages; page++) {
    const res = await fetch(`${url}/networks/solana/tokens/${mint}/pools?page=${page}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Coingecko ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { data: any[] };
    for (const p of body.data ?? []) {
      const a = p.attributes;
      const r = p.relationships;
      const isBase = r.base_token.data.id === `solana_${mint}`;
      const priceUsd = Number(isBase ? a.base_token_price_usd : a.quote_token_price_usd);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;
      out.push({
        pool: a.address,
        dex: r.dex.data.id,
        name: a.name,
        priceUsd,
        liquidityUsd: Number(a.reserve_in_usd) || 0,
        volume24hUsd: Number(a.volume_usd?.h24) || 0,
        pairedPriceUsd: Number(isBase ? a.quote_token_price_usd : a.base_token_price_usd) || 0,
      });
    }
    if ((body.data ?? []).length < 20) break;
  }
  return out;
}

function weightedMedian(values: { v: number; w: number }[]): number {
  const sorted = [...values].sort((a, b) => a.v - b.v);
  const total = sorted.reduce((s, x) => s + x.w, 0);
  let acc = 0;
  for (const x of sorted) {
    acc += x.w;
    if (acc >= total / 2) return x.v;
  }
  return sorted[sorted.length - 1].v;
}

// Constant-product pools: selling dx of a token with x on its side of the pool moves price by
// (x/(x+dx))^2. Solve for the dx that causes `drop`; the token side holds half the pool's USD reserve.
// Exact for constant-product pools. Concentrated-liquidity pools get a measured depth instead
// (see depth.ts); this formula is only their fallback.
function exitDepthForPool(p: PoolQuote, drop: number): number {
  if (p.exitDepthUsd !== undefined && Number.isFinite(p.exitDepthUsd)) return Math.max(0, p.exitDepthUsd);
  return (p.liquidityUsd / 2) * (1 / Math.sqrt(1 - drop) - 1);
}

export const EXIT_DROP = CONFIG.exitDropPct;

export function aggregate(mint: string, pools: PoolQuote[], source = ""): FeedResult {
  const rejected: FeedResult["poolsRejected"] = [];
  let candidates = pools.filter((p) => {
    if (p.excluded) {
      rejected.push({ pool: p.pool, name: p.name, reason: p.excluded });
      return false;
    }
    if (p.liquidityUsd < CONFIG.minLiquidityUsd) {
      rejected.push({ pool: p.pool, name: p.name, reason: `liquidity $${Math.round(p.liquidityUsd)} below floor` });
      return false;
    }
    // Research showed most cross-pool "divergences" were idle pools with stale prices.
    if (p.volume24hUsd < CONFIG.minVolume24hUsd) {
      rejected.push({ pool: p.pool, name: p.name, reason: `stale: $${Math.round(p.volume24hUsd)} traded in 24h` });
      return false;
    }
    return true;
  });
  if (candidates.length === 0) throw new Error(`No pools above $${CONFIG.minLiquidityUsd} liquidity for ${mint}`);

  // Pass 1: rough median, then reject outliers by relative deviation.
  const med1 = weightedMedian(candidates.map((p) => ({ v: p.priceUsd, w: p.liquidityUsd })));
  const devs = candidates.map((p) => ({ v: Math.abs(p.priceUsd / med1 - 1), w: p.liquidityUsd }));
  const mad = weightedMedian(devs);
  const band = Math.max(CONFIG.minBandPct, CONFIG.madMultiplier * mad);
  candidates = candidates.filter((p) => {
    const d = Math.abs(p.priceUsd / med1 - 1);
    if (d > band) {
      rejected.push({ pool: p.pool, name: p.name, reason: `${(d * 100).toFixed(1)}% off median (band ${(band * 100).toFixed(1)}%)` });
      return false;
    }
    return true;
  });

  // Pass 2: final price and confidence from the pools that survived.
  const price = weightedMedian(candidates.map((p) => ({ v: p.priceUsd, w: p.liquidityUsd })));
  const totalW = candidates.reduce((s, p) => s + p.liquidityUsd, 0);
  const variance = candidates.reduce((s, p) => s + p.liquidityUsd * (p.priceUsd - price) ** 2, 0) / totalW;
  const prices = candidates.map((p) => p.priceUsd);
  const topVolume = [...pools].sort((a, b) => b.volume24hUsd - a.volume24hUsd)[0];

  return {
    mint,
    priceUsd: price,
    confidenceUsd: Math.sqrt(variance),
    liquidityUsd: totalW,
    exitDepthUsd: candidates.reduce((s, p) => s + exitDepthForPool(p, CONFIG.exitDropPct), 0),
    exitDepthDropPct: CONFIG.exitDropPct * 100,
    exitDepthMeasuredPct: (candidates.filter((p) => p.depthMethod && p.depthMethod !== "constant-product")
      .reduce((s, p) => s + p.liquidityUsd, 0) / totalW) * 100,
    poolsUsed: candidates.length,
    poolsRejected: rejected,
    naiveTopVolumePriceUsd: topVolume?.priceUsd ?? null,
    poolSpreadPct: (Math.max(...prices) / Math.min(...prices) - 1) * 100,
    computedAt: new Date().toISOString(),
    source,
  };
}

async function main() {
  const [mint, flag] = process.argv.slice(2);
  if (!mint) {
    console.error("Usage: node aggregator/src/aggregate.ts <solana-mint> [--json]");
    process.exit(1);
  }
  const { source } = apiBase();
  const pools = await withMeasuredDepth(mint, await fetchPools(mint), CONFIG.exitDropPct);
  const feed = aggregate(mint, pools, source);
  // Seed the smoother from the deepest pool's last 6 hours, then apply the live aggregate.
  const deepest = [...pools].sort((a, b) => b.liquidityUsd - a.liquidityUsd)[0];
  const history = await fetchCloses(deepest.pool, mint).catch(() => []);
  const now = Math.floor(Date.now() / 1000);
  const seeded = seed(history.filter((c) => c.ts < now));
  const smooth = step(seeded, feed.priceUsd, Math.max(now, (seeded?.lastTs ?? 0) + 1));
  if (flag === "--json") return console.log(JSON.stringify({ ...feed, smoothing: smooth }, null, 2));

  const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  console.log(`Tailfeed ${mint}`);
  console.log(`  price        $${feed.priceUsd.toPrecision(6)}  ± $${feed.confidenceUsd.toPrecision(3)}`);
  console.log(`  30m EMA      $${smooth.ema.toPrecision(6)}  (status: ${smooth.status})`);
  console.log(`  collateral   $${smooth.collateral.toPrecision(6)}  = min(spot, EMA), what a lender should use`);
  console.log(`  naive price  $${feed.naiveTopVolumePriceUsd?.toPrecision(6)} (top-volume pool only)`);
  console.log(`  liquidity    ${usd(feed.liquidityUsd)} across ${feed.poolsUsed} pools (spread ${feed.poolSpreadPct.toFixed(2)}%)`);
  console.log(`  exit depth   ${usd(feed.exitDepthUsd)} sellable before a ${feed.exitDepthDropPct}% drop (${feed.exitDepthMeasuredPct.toFixed(0)}% of liquidity measured from pool state)`);
  for (const r of feed.poolsRejected) console.log(`  rejected     ${r.name}: ${r.reason}`);
  console.log(`  Data by Coingecko API · ${feed.source}`);
}

import { pathToFileURL } from "node:url";
import { seed, step } from "./smoother.ts";
import { withMeasuredDepth } from "./depth.ts";
if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
