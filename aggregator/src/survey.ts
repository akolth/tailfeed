// Survey: run the aggregator across many Solana tokens, from blue chips to tiny ones,
// and show where a naive single-pool price disagrees with Tailfeed.
// Run: node --env-file=.env aggregator/src/survey.ts [maxTokens]
import { aggregate, apiBase, fetchPools, type FeedResult } from "./aggregate.ts";
import { writeFileSync, mkdirSync } from "node:fs";

const SKIP = new Set([
  "So11111111111111111111111111111111111111112", // SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

async function get(path: string) {
  const { url, headers } = apiBase();
  const res = await fetch(`${url}${path}`, { headers });
  if (!res.ok) throw new Error(`${res.status} on ${path}`);
  return (await res.json()) as any;
}

async function candidateTokens(max: number): Promise<{ mint: string; name: string; from: string }[]> {
  const found = new Map<string, { mint: string; name: string; from: string }>();
  const sources: [string, string][] = [
    ["/networks/solana/pools?page=1", "top pools"],
    ["/networks/solana/pools?page=3", "top pools p3"],
    ["/networks/solana/trending_pools?page=1", "trending"],
    ["/networks/solana/trending_pools?page=2", "trending p2"],
    ["/networks/solana/new_pools?page=1", "new pools"],
  ];
  for (const [path, from] of sources) {
    const body = await get(path);
    for (const p of body.data ?? []) {
      const mint = String(p.relationships.base_token.data.id).replace(/^solana_/, "");
      if (SKIP.has(mint) || found.has(mint)) continue;
      found.set(mint, { mint, name: String(p.attributes.name).split(" / ")[0], from });
    }
  }
  // Spread the sample across sources so we get big, mid and tiny tokens.
  const bySource = new Map<string, typeof found extends Map<any, infer V> ? V[] : never>();
  for (const t of found.values()) (bySource.get(t.from) ?? bySource.set(t.from, []).get(t.from)!).push(t);
  const out: { mint: string; name: string; from: string }[] = [];
  while (out.length < max && [...bySource.values()].some((l) => l.length)) {
    for (const l of bySource.values()) if (l.length && out.length < max) out.push(l.shift()!);
  }
  return out;
}

async function main() {
  const max = Number(process.argv[2] ?? 24);
  const tokens = await candidateTokens(max);
  const rows: (FeedResult & { name: string; from: string; naiveGapPct: number | null; error?: string })[] = [];
  for (const t of tokens) {
    try {
      const pools = await fetchPools(t.mint);
      const f = aggregate(t.mint, pools, "Coingecko API");
      const naiveGapPct = f.naiveTopVolumePriceUsd ? (f.naiveTopVolumePriceUsd / f.priceUsd - 1) * 100 : null;
      rows.push({ ...f, name: t.name, from: t.from, naiveGapPct });
    } catch (e: any) {
      rows.push({ name: t.name, from: t.from, mint: t.mint, error: e.message } as any);
    }
  }
  mkdirSync("research", { recursive: true });
  writeFileSync("research/survey.json", JSON.stringify(rows, null, 2));

  const usd = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
  console.log(["token", "source", "liquidity", "pools", "rejected", "spread%", "naive gap%", "exit depth"].join(" | "));
  for (const r of rows.sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1))) {
    if (r.error) { console.log(`${r.name} | ${r.from} | ERROR ${r.error}`); continue; }
    console.log([r.name.slice(0, 18), r.from, usd(r.liquidityUsd), r.poolsUsed, r.poolsRejected.length,
      r.poolSpreadPct.toFixed(2), r.naiveGapPct?.toFixed(2), usd(r.exitDepthUsd)].join(" | "));
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
