// Hunt for thin-pool price divergence: moments when one pool's price spiked away from
// the token's liquidity-weighted price. These are the moments a naive single-pool oracle
// would have been fooled, and the best demo material for Tailfeed.
// Run: node --env-file=.env aggregator/src/hunt.ts [mint ...]   (defaults to multi-pool tokens from research/survey.json)
import { apiBase, fetchPools } from "./aggregate.ts";
import { readFileSync, writeFileSync } from "node:fs";

const FLOOR = Number(process.env.MIN_LIQUIDITY_USD ?? 5_000);

async function ohlcv(pool: string, mint: string): Promise<Map<number, { h: number; c: number; v: number }>> {
  const { url, headers } = apiBase();
  const res = await fetch(`${url}/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5&limit=1000&token=${mint}&currency=usd`, { headers });
  if (!res.ok) return new Map();
  const body = (await res.json()) as any;
  const m = new Map<number, { h: number; c: number; v: number }>();
  for (const [t, , h, , c, v] of body.data?.attributes?.ohlcv_list ?? []) m.set(t, { h, c, v });
  return m;
}

function weightedMedian(xs: { v: number; w: number }[]) {
  const s = [...xs].sort((a, b) => a.v - b.v);
  const tot = s.reduce((a, x) => a + x.w, 0);
  let acc = 0;
  for (const x of s) if ((acc += x.w) >= tot / 2) return x.v;
  return s.at(-1)!.v;
}

async function main() {
  let mints = process.argv.slice(2);
  if (!mints.length) {
    const survey = JSON.parse(readFileSync("research/survey.json", "utf8"));
    mints = survey.filter((r: any) => !r.error && r.poolsUsed + r.poolsRejected.length >= 3).map((r: any) => r.mint);
  }
  const events: any[] = [];
  for (const mint of mints) {
    const pools = (await fetchPools(mint)).sort((a, b) => b.liquidityUsd - a.liquidityUsd).slice(0, 10);
    const series = await Promise.all(pools.map(async (p) => ({ p, s: await ohlcv(p.pool, mint) })));
    const deep = series.filter((x) => x.p.liquidityUsd >= FLOOR && x.s.size);
    if (!deep.length) continue;
    const times = new Set<number>();
    deep.forEach((x) => x.s.forEach((_, t) => times.add(t)));
    const main = deep[0];
    let prevMainClose: number | undefined;
    for (const t of [...times].sort((a, b) => a - b)) {
      // A) single-pool wick: the main pool's high vs its previous close (what a spot-reading oracle sees)
      const mb = main.s.get(t);
      if (mb && prevMainClose) {
        const wick = mb.h / prevMainClose - 1;
        if (wick > 0.3) events.push({ kind: "wick", mint, token: main.p.name, pool: main.p.pool, dex: main.p.dex,
          poolLiquidityUsd: Math.round(main.p.liquidityUsd), time: new Date(t * 1000).toISOString(),
          high: mb.h, prevClose: prevMainClose, close: mb.c, gapPct: +(wick * 100).toFixed(1), barVolumeUsd: Math.round(mb.v) });
      }
      if (mb) prevMainClose = mb.c;
      // B) cross-pool divergence: a pool's close vs the weighted price of the *other* deep pools
      for (const { p, s } of series) {
        const b = s.get(t);
        if (!b || p.liquidityUsd < 500) continue;
        const ref = deep.filter((x) => x.p.pool !== p.pool && x.s.has(t)).map((x) => ({ v: x.s.get(t)!.c, w: x.p.liquidityUsd }));
        if (!ref.length) continue;
        const fair = weightedMedian(ref);
        const gap = b.c / fair - 1;
        if (Math.abs(gap) > 0.05) events.push({ kind: "divergence", mint, token: p.name, pool: p.pool, dex: p.dex,
          poolLiquidityUsd: Math.round(p.liquidityUsd), time: new Date(t * 1000).toISOString(),
          poolClose: b.c, fairPrice: fair, gapPct: +(gap * 100).toFixed(1), barVolumeUsd: Math.round(b.v) });
      }
    }
  }
  events.sort((a, b) => Math.abs(b.gapPct) - Math.abs(a.gapPct));
  writeFileSync("research/divergences.json", JSON.stringify(events, null, 2));
  for (const kind of ["wick", "divergence"]) {
    const ev = events.filter((e) => e.kind === kind);
    console.log(`\n${kind.toUpperCase()}: ${ev.length} events`);
    for (const e of ev.slice(0, 10))
      console.log(`${e.time} | ${e.token} | ${e.dex} liq $${e.poolLiquidityUsd.toLocaleString()} | ${e.gapPct > 0 ? "+" : ""}${e.gapPct}% | bar vol $${e.barVolumeUsd.toLocaleString()}`);
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
