// Dev-only fixtures for break-testing the explorer. web/dev.ts serves these in place of the live
// /api/* responses when the `tf-data` cookie is set (the Demo / Worst case toggle sets it). Same
// shapes as api/feeds.ts, api/history.ts and api/quote.ts. Never deployed: only dev.ts imports it.

export type DataState = "worst" | "empty" | "one" | "many" | "error";
export const STATES: DataState[] = ["worst", "empty", "one", "many", "error"];

const NOW = () => Math.floor(Date.now() / 1000);
const PUB = "GnttBsp12jAxpHYugDnuTtTmkbdyne2AcPNDUVQoCvfJ";
// Real-shaped base58 keys: mints are 43-44 chars, signatures 87-88.
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function key(seed: number, len: number) {
  let s = seed * 9301 + 49297, out = "";
  for (let i = 0; i < len; i++) { s = (s * 9301 + 49297) % 233280; out += B58[s % 58]; }
  return out;
}

type Feed = Record<string, any>;
function feed(i: number, f: Partial<Feed> & { symbol: string }): Feed {
  const spot = f.spot ?? 0.0012;
  const ageSec = f.ageSec ?? 18;
  return {
    mint: key(i + 1, 44) + "", feed: key(i + 101, 44), ema: spot, collateral: spot, confidence: 0,
    status: "accepted", pendingCount: 0, liquidityUsd: 250_000, exitDepthUsd: 3_250, poolsUsed: 3,
    lastSlot: 529_083_799, publisher: PUB, ...f, spot, ageSec, lastTs: NOW() - ageSec,
  };
}

// Worst case: one failure per row, spread down the table the way real data mixes them.
// Symbols come from Metaplex metadata: free text, at most 10 bytes, not unique.
const WORST = () => [
  // CJK ticker (9 bytes), seven-figure liquidity, a fall being held 2/3, price well under spot
  feed(0, { symbol: "中本聪", spot: 0.08412, collateral: 0.05182, status: "held", pendingCount: 2,
    liquidityUsd: 12_840_512, exitDepthUsd: 1_284_190, poolsUsed: 14, ageSec: 0 }),
  // 10-char ticker at the byte limit; every pool excluded so exit depth is 0; three days stale
  feed(1, { symbol: "BONKFATHER", spot: 0.0000412, liquidityUsd: 5_000, exitDepthUsd: 0, poolsUsed: 1, ageSec: 259_200 }),
  // one-letter ticker, trillion-supply price, publisher clock a few seconds ahead of the server
  feed(2, { symbol: "X", spot: 0.000000000412, collateral: 0.000000000412, status: "confirmed-jump",
    liquidityUsd: 61_204, exitDepthUsd: 795, poolsUsed: 2, ageSec: -4 }),
  // emoji ticker (4 bytes), price above $1,000
  feed(3, { symbol: "🐸", spot: 1284.5, collateral: 1284.5, liquidityUsd: 98_410, exitDepthUsd: 2_204, poolsUsed: 1 }),
  // two different tokens sharing a ticker: common on pump.fun
  feed(4, { symbol: "PEPE", spot: 0.00000871, liquidityUsd: 44_120, exitDepthUsd: 573 }),
  feed(5, { symbol: "PEPE", spot: 0.0213, liquidityUsd: 1_920_004, exitDepthUsd: 41_882, poolsUsed: 9 }),
  // feed account created but never published: every number zero
  feed(6, { symbol: "michi", spot: 0, collateral: 0, ema: 0, status: "initialised", liquidityUsd: 0, exitDepthUsd: 0, poolsUsed: 0, ageSec: 1_796_315_273 }),
  // ticker with a space and a dollar sign
  feed(7, { symbol: "$WIF HAT", spot: 0.3307, liquidityUsd: 702_331, exitDepthUsd: 9_130, poolsUsed: 5, ageSec: 599 }),
  // listed in config but the feed account is gone
  { symbol: "GOAT", mint: key(9, 44), feed: key(109, 44), missing: true },
];

const ONE = () => [feed(0, { symbol: "INFINITE", spot: 0.0001186, liquidityUsd: 31_234, exitDepthUsd: 406, poolsUsed: 1, status: "held", pendingCount: 1 })];

const TICKERS = ["POPCAT", "MEW", "BOME", "SLERF", "MYRO", "WEN", "SAMO", "PONKE", "GIGA", "MOODENG", "PNUT", "CHILLGUY", "FWOG", "RETARDIO", "MICHI", "SC", "LOCKIN", "ZEREBRO", "GRIFFAIN", "ARC"];
const MANY = () => Array.from({ length: 60 }, (_, i) => feed(i, {
  symbol: TICKERS[i % TICKERS.length] + (i >= TICKERS.length ? String(Math.floor(i / TICKERS.length) + 1) : ""),
  spot: 0.0001 * (i + 1), liquidityUsd: 20_000 + i * 31_337, exitDepthUsd: 260 + i * 410, ageSec: 10 + (i % 7),
}));

export function feeds(state: DataState) {
  if (state === "error") return { status: 502, body: { error: "fetch failed: request to the RPC provider timed out after 30000 ms while reading 60 feed accounts (getMultipleAccountsInfo)" } };
  const list = state === "worst" ? WORST() : state === "one" ? ONE() : state === "many" ? MANY() : [];
  return { status: 200, body: { now: NOW(), feeds: list } };
}

function events(f: Feed, n: number) {
  const out = [];
  const t0 = NOW() - n * 60;
  for (let i = 0; i < n; i++) {
    const wob = 1 + 0.03 * Math.sin(i / 7);
    const crash = f.status === "held" && i > n - 4;
    const spot = f.spot * wob * (crash ? 0.38 : 1);
    out.push({ observedAt: t0 + i * 60, spot, ema: f.spot * wob, collateral: crash ? spot : Math.min(spot, f.spot * wob),
      exitDepthUsd: Math.round(f.exitDepthUsd * wob), status: crash ? "held" : "accepted", signature: key(i + 500, 88) });
  }
  return out;
}

const find = (list: Feed[], key: string) =>
  list.find((x) => x.mint === key) ?? list.find((x) => x.symbol.toLowerCase() === key.toLowerCase());

export function history(state: DataState, symbol: string) {
  const r = feeds(state);
  if (r.status !== 200) return r;
  const f = find((r.body as any).feeds, symbol);
  if (!f) return { status: 404, body: { error: "unknown feed" } };
  // per-ticker history shapes: the full 500, exactly one event, none at all
  const n = f.symbol === "中本聪" ? 500 : f.symbol === "X" || state === "one" ? 1 : f.symbol === "BONKFATHER" || f.status === "initialised" ? 0 : 180;
  return { status: 200, body: { symbol: f.symbol, events: events(f, n) } };
}

export function quote(state: DataState, symbol: string, usd: number) {
  const r = feeds(state);
  if (r.status !== 200) return r;
  const f = find((r.body as any).feeds, symbol);
  if (!f || f.missing) return { status: 404, body: { error: "unknown market" } };
  if (!(usd > 0 && usd <= 1e9)) return { status: 400, body: { error: "usd must be between 0 and 1,000,000,000" } };
  if (f.ageSec > 600) return { status: 409, body: { error: "feed is older than the market allows; the lender refuses to quote" } };
  const tokens = f.spot > 0 ? usd / f.spot : 0;
  const collateralValueUsd = tokens * f.collateral;
  const cappedValueUsd = Math.min(collateralValueUsd, f.exitDepthUsd);
  const marketMaxDebt = f.exitDepthUsd * 0.5;
  // the CJK market has more debt than its (shrunk) cap allows: closed to new loans
  const marketDebtUsd = f.symbol === "中本聪" ? 903_412.55 : 0;
  return { status: 200, body: {
    symbol: f.symbol, usd, tokens, spot: f.spot, collateral: f.collateral, exitDepthUsd: f.exitDepthUsd, status: f.status,
    feedAgeSec: f.ageSec, market: key(77, 44), ltvBps: 5000, marketDebtUsd,
    naiveMaxDebt: usd * 0.5, collateralValueUsd, cappedValueUsd, positionMaxDebt: cappedValueUsd * 0.5,
    marketMaxDebt, marketRoom: Math.max(0, marketMaxDebt - marketDebtUsd),
  } };
}
