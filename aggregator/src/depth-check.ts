// For one token, show each pool's exit depth by the constant-product formula and as measured from the
// pool's mainnet state, plus a decode check: the price implied by the decoded pool against Coingecko's.
//   npm run depth -- <mint>

import { apiBase } from "./aggregate.ts";
import { PROGRAMS, constantProductDepth, decodeLbPair, decodeRaydiumClmm, decodeWhirlpool, getAccounts, measureDepths } from "./depth.ts";

const DROP = 0.05;
const mint = process.argv[2];
if (!mint) throw new Error("usage: depth-check.ts <mint>");
const { url, headers } = apiBase();
const res = await fetch(`${url}/networks/solana/tokens/${mint}/pools?page=1&include=dex`, { headers, signal: AbortSignal.timeout(20_000) });
if (!res.ok) throw new Error(`Coingecko ${res.status}`);
const pools = ((await res.json()) as any).data
  .map((p: any) => {
    const a = p.attributes, isBase = p.relationships.base_token.data.id === `solana_${mint}`;
    return {
      pool: a.address as string, dex: p.relationships.dex.data.id as string, liquidityUsd: Number(a.reserve_in_usd),
      pairedPriceUsd: Number(isBase ? a.quote_token_price_usd : a.base_token_price_usd),
      cgPriceInPaired: Number(isBase ? a.base_token_price_quote_token : a.quote_token_price_base_token),
    };
  })
  .filter((p: any) => p.liquidityUsd >= 5000);

const depths = await measureDepths(mint, pools, DROP);
const accounts = await getAccounts(pools.map((p: any) => p.pool));
const decimals = new Map<string, number>();
const dec = async (m: string) => {
  if (!decimals.has(m)) decimals.set(m, (await getAccounts([m]))[0]!.data.readUInt8(44));
  return decimals.get(m)!;
};

// Price of `mint` in the paired token, implied by the decoded pool state.
async function impliedPrice(owner: string, d: Buffer): Promise<number | undefined> {
  if (owner === PROGRAMS.dlmm) {
    const p = decodeLbPair(d);
    const xInY = Math.pow(1 + p.binStep / 10_000, p.activeId) * 10 ** ((await dec(p.mintX)) - (await dec(p.mintY)));
    return p.mintX === mint ? xInY : 1 / xInY;
  }
  if (owner === PROGRAMS.whirlpool || owner === PROGRAMS.raydiumClmm) {
    const p = owner === PROGRAMS.whirlpool ? decodeWhirlpool(d) : decodeRaydiumClmm(d);
    const aInB = p.sqrtPrice ** 2 * 10 ** ((await dec(p.mintA)) - (await dec(p.mintB)));
    return p.mintA === mint ? aInB : 1 / aInB;
  }
}

const usd = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
console.log("dex".padEnd(16), "pool".padEnd(11), "liquidity".padStart(11), "formula".padStart(9), "measured".padStart(9), "x".padStart(6), "  decode check / method");
let fTotal = 0, mTotal = 0;
for (const [i, p] of pools.entries()) {
  const d = depths.get(p.pool)!;
  const f = constantProductDepth(p.liquidityUsd, DROP);
  const a = accounts[i];
  const implied = a ? await impliedPrice(a.owner, a.data) : undefined;
  const check = implied === undefined ? "" : `price ${(implied / p.cgPriceInPaired * 100 - 100).toFixed(2)}% vs Coingecko · `;
  if (!d.excluded) { fTotal += f; mTotal += d.exitDepthUsd; }
  console.log(
    p.dex.padEnd(16), p.pool.slice(0, 10) + "…", usd(p.liquidityUsd).padStart(11), usd(f).padStart(9),
    (d.excluded ? "excluded" : usd(d.exitDepthUsd)).padStart(9), (d.excluded ? "" : (d.exitDepthUsd / f).toFixed(2)).padStart(6),
    ` ${check}${d.excluded ?? d.method}${d.detail ? ` (${d.detail})` : ""}`,
  );
}
console.log(`\ntotal exit depth: formula ${usd(fTotal)}, measured ${usd(mTotal)}`);
process.exit(0);
