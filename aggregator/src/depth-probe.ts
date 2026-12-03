// Experiment: measure each pool's price impact from its recent trades (Coingecko API
// /pools/{pool}/trades), and compare the implied exit depth with the constant-product formula.
//   node --env-file=.env aggregator/src/depth-probe.ts <mint>
//
// Model: between consecutive trades, d ln(price in SOL) = b1*q_t + b2*q_(t-1) + noise, where q is the
// signed USD size (buys +, sells -). Execution prices are averages over a trade, so a trade's impact
// shows up across two price steps; b1 + b2 estimates the marginal impact per dollar, lambda.
// A sell that moves the price down 5% is then about ln(1/0.95) / lambda dollars.

import { apiBase } from "./aggregate.ts";

const DROP = 0.05;
const mint = process.argv[2];
if (!mint) throw new Error("usage: depth-probe.ts <mint>");
const { url, headers } = apiBase();
const get = async (path: string) => {
  const r = await fetch(url + path, { headers, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`Coingecko ${r.status} on ${path.split("?")[0]}`);
  return (await r.json()) as any;
};

type Trade = { t: number; p: number; q: number };

function fit(trades: Trade[]) {
  // OLS without intercept on two regressors.
  let sxx = 0, sxy = 0, syy = 0, sx1 = 0, sy1 = 0, n = 0;
  for (let i = 2; i < trades.length; i++) {
    const d = Math.log(trades[i].p / trades[i - 1].p);
    if (!Number.isFinite(d) || Math.abs(d) > 0.3) continue; // skip data glitches
    const x = trades[i].q, y = trades[i - 1].q;
    sxx += x * x; sxy += x * y; syy += y * y; sx1 += x * d; sy1 += y * d; n++;
  }
  const det = sxx * syy - sxy * sxy;
  if (n < 30 || det <= 0) return undefined;
  const b1 = (sx1 * syy - sy1 * sxy) / det;
  const b2 = (sy1 * sxx - sx1 * sxy) / det;
  return { lambda: b1 + b2, n };
}

const pools = (await get(`/networks/solana/tokens/${mint}/pools?page=1&include=dex`)).data as any[];
console.log("dex".padEnd(18), "pool".padEnd(12), "liquidity".padStart(11), "CP exit".padStart(9), "measured".padStart(9), "ratio".padStart(6), " trades");
for (const p of pools) {
  const a = p.attributes;
  const liq = Number(a.reserve_in_usd);
  if (liq < 5000) continue;
  const dex = p.relationships.dex.data.id;
  const body = await get(`/networks/solana/pools/${a.address}/trades?trade_volume_in_usd_greater_than=0`);
  const trades: Trade[] = (body.data ?? [])
    .map((x: any) => x.attributes)
    .filter((x: any) => !x.is_anomalous)
    .map((x: any) => {
      const buy = x.to_token_address === mint;
      const p = Number(buy ? x.price_to_in_currency_token : x.price_from_in_currency_token);
      return { t: Date.parse(x.block_timestamp), p, q: (buy ? 1 : -1) * Number(x.volume_in_usd) };
    })
    .filter((x: Trade) => x.p > 0 && Number.isFinite(x.q))
    .sort((x: Trade, y: Trade) => x.t - y.t);
  const cp = (liq / 2) * (1 / Math.sqrt(1 - DROP) - 1);
  const f = fit(trades);
  const measured = f && f.lambda > 0 ? Math.log(1 / (1 - DROP)) / f.lambda : NaN;
  console.log(
    dex.padEnd(18), a.address.slice(0, 10) + "…", ("$" + Math.round(liq).toLocaleString()).padStart(11),
    ("$" + Math.round(cp).toLocaleString()).padStart(9),
    (Number.isFinite(measured) ? "$" + Math.round(measured).toLocaleString() : "n/a").padStart(9),
    (Number.isFinite(measured) ? (measured / cp).toFixed(2) : "").padStart(6),
    ` ${trades.length}${f ? ` (fit ${f.n})` : ""}`,
  );
}
