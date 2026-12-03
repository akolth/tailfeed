// Breaker demo: replay a real long-tail episode through a separate devnet feed, so the circuit
// breaker can be watched doing its job. Live feeds rarely move 50% in five minutes; this one did.
//
//   npm run replay -- --fetch   save the episode's candles (Coingecko API) to publisher/replay/
//   npm run replay -- --start   create a fresh replay feed and lend market, and start the clock
//
// The publisher (publish.ts) then publishes one candle every 5 minutes, in real time, exactly as
// they closed on the day, and holds the last close once the episode ends. Only the timestamps are
// new: the program only accepts observations stamped close to now.
//
// Each --start uses a new feed account (the feed's state, including its breaker, can't be reset),
// so commit publisher/replay/current.json and lend/devnet.json and redeploy after starting one.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createMint, mintTo } from "@solana/spl-token";
import { apiBase } from "../../aggregator/src/aggregate.ts";
import { connection, createFeedIx, feedPda, loadWallet } from "./program.ts";
import { USD6, DECIMALS, borrowVaultPda, createMarketIx, loadDevnet, marketPda, saveDevnet } from "../../lend/src/client.ts";

export const CANDLE_SEC = 300;
const DIR = new URL("../replay/", import.meta.url);
export const CURRENT_FILE = new URL("current.json", DIR);

export type Episode = {
  id: string;
  title: string;
  token: string;
  sourceMint: string;
  pool: string;
  from: string;
  to: string;
  source: string;
  // Liquidity isn't recorded per candle, so it's modelled: a constant-product pool anchored to a
  // real measurement of the same pool (price, liquidity and exit depth on 1 Dec, research/survey.json).
  anchor: { priceUsd: number; liquidityUsd: number; exitDepthPct: number; measured: string };
  candles: { ts: number; close: number; volumeUsd: number }[];
};

export type Replay = { symbol: string; mint: string; episode: string; startedAt: number; sourceMint: string; from: string; to: string };

const INFINITE: Omit<Episode, "candles"> = {
  id: "infinite-2026-11-30",
  title: "INFINITE launch, 30 Nov 2026",
  token: "INFINITE",
  sourceMint: "daKZvBEvEvtnX5nhHjoNiuSTWQu5EFWBEJDPkZnm7or",
  pool: "D4vs4bTfSRRPaew5uLSkxbsgSTxYqkGRJiokfNMwSHKt",
  from: "2026-11-30T14:00:00Z",
  to: "2026-11-30T16:30:00Z",
  source: "Coingecko API onchain OHLCV, 5-minute closes, INFINITE/SOL on PumpSwap",
  anchor: { priceUsd: 0.0004202298487, liquidityUsd: 76689.9678, exitDepthPct: 1.3, measured: "2026-12-01" },
};

export const loadEpisode = (id: string): Episode => JSON.parse(readFileSync(new URL(`${id}.json`, DIR), "utf8"));
export function loadReplay(): Replay | undefined {
  try { return JSON.parse(readFileSync(CURRENT_FILE, "utf8")); } catch { return undefined; }
}

// What the feed publishes at `now`: the candle due (or the last one, held), with modelled depth.
export function replayAt(ep: Episode, startedAt: number, now: number) {
  const i = Math.min(ep.candles.length - 1, Math.floor((now - startedAt) / CANDLE_SEC));
  if (i < 0) return undefined;
  const c = ep.candles[i];
  const liquidityUsd = ep.anchor.liquidityUsd * Math.sqrt(c.close / ep.anchor.priceUsd);
  return {
    index: i,
    held: i === ep.candles.length - 1 && now - startedAt >= ep.candles.length * CANDLE_SEC,
    slotStart: startedAt + i * CANDLE_SEC,
    priceUsd: c.close,
    liquidityUsd,
    exitDepthUsd: liquidityUsd * ep.anchor.exitDepthPct / 100,
  };
}

async function fetchEpisode() {
  const { url, headers } = apiBase();
  const from = Date.parse(INFINITE.from) / 1000, to = Date.parse(INFINITE.to) / 1000;
  const n = (to - from) / CANDLE_SEC + 1;
  const res = await fetch(`${url}/networks/solana/pools/${INFINITE.pool}/ohlcv/minute?aggregate=5&limit=${n + 5}&before_timestamp=${to + CANDLE_SEC}&token=${INFINITE.sourceMint}&currency=usd`, { headers });
  if (!res.ok) throw new Error(`Coingecko ${res.status}`);
  const rows: number[][] = ((await res.json()) as any).data.attributes.ohlcv_list;
  const candles = rows.filter((r) => r[0] >= from && r[0] <= to).sort((a, b) => a[0] - b[0])
    .map(([ts, , , , close, volumeUsd]) => ({ ts, close, volumeUsd: Math.round(volumeUsd) }));
  if (candles.length !== n) throw new Error(`expected ${n} candles, got ${candles.length}`);
  writeFileSync(new URL(`${INFINITE.id}.json`, DIR), JSON.stringify({ ...INFINITE, candles }, null, 2) + "\n");
  console.log(`saved ${candles.length} candles to publisher/replay/${INFINITE.id}.json`);
}

async function start() {
  const conn = connection();
  const admin = loadWallet();
  const opts = { commitment: "confirmed" as const };
  const ep = loadEpisode(INFINITE.id);
  const symbol = "INF replay"; // 10 bytes, the onchain limit

  // The feed is keyed by a fresh address that stands in for a mint: the replay is not a real token.
  const feedMint = Keypair.generate().publicKey;
  console.log("create_feed", await sendAndConfirmTransaction(conn, new Transaction().add(createFeedIx(admin.publicKey, feedMint)), [admin], opts));

  // A lend market priced by it, like the live feeds' markets (mock collateral, 50% LTV, 10-min staleness).
  const cfg = loadDevnet();
  if (!cfg?.borrowMint) throw new Error("run `npm run lend:setup` first");
  const borrowMint = new PublicKey(cfg.borrowMint);
  const collateralMint = await createMint(conn, admin, admin.publicKey, null, DECIMALS, undefined, opts);
  const market = marketPda(collateralMint);
  const ctx = { collateralMint, feedMint, borrowMint };
  console.log("create_market", await sendAndConfirmTransaction(conn, new Transaction().add(createMarketIx(admin.publicKey, ctx, 5_000, 600)), [admin], opts));
  await mintTo(conn, admin, borrowMint, borrowVaultPda(market), admin, 1_000_000n * BigInt(USD6), [], opts);
  cfg.markets = cfg.markets.filter((m) => m.symbol !== symbol); // an earlier replay's market is retired with its feed
  cfg.markets.push({ symbol, feedMint: feedMint.toBase58(), collateralMint: collateralMint.toBase58(), market: market.toBase58() });
  saveDevnet(cfg);

  const replay: Replay = { symbol, mint: feedMint.toBase58(), episode: ep.id, startedAt: Math.floor(Date.now() / 1000), sourceMint: ep.sourceMint, from: ep.from, to: ep.to };
  writeFileSync(CURRENT_FILE, JSON.stringify(replay, null, 2) + "\n");
  console.log(`replay feed ${feedPda(feedMint).toBase58()} starts now; ${ep.candles.length} candles, one every 5 minutes`);
  console.log("commit publisher/replay/current.json and lend/devnet.json, then restart the publisher and redeploy");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--fetch")) await fetchEpisode();
  else if (process.argv.includes("--start")) await start();
  else console.log("usage: npm run replay -- --fetch | --start");
  process.exit(0);
}
