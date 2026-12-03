// Tailfeed publisher: every INTERVAL_SEC, price each feed from Coingecko API pool data and
// push it to the Tailfeed program on devnet.
//
//   npm run publish            # loop forever
//   npm run publish -- --once  # one round, then exit
//
// For every update it also runs the TypeScript smoother on the onchain state first, then reads
// the account back and checks the program reached the same result. Any mismatch is logged loudly:
// the offchain preview and the onchain circuit breaker must never disagree.

import { mkdirSync, appendFileSync } from "node:fs";
import { PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { EXIT_DROP, aggregate, apiBase, fetchPools } from "../../aggregator/src/aggregate.ts";
import { withMeasuredDepth } from "../../aggregator/src/depth.ts";
import { DEFAULT_SMOOTHER, step, type SmootherState } from "../../aggregator/src/smoother.ts";
import { DEMO_FEEDS, connection, decodeFeed, feedPda, loadWallet, toWad, updateFeedIx, type Feed } from "./program.ts";

const INTERVAL_SEC = Number(process.env.INTERVAL_SEC ?? 60);
const LOG_DIR = new URL("../out/", import.meta.url);
const LOG_FILE = new URL("updates.jsonl", LOG_DIR);

const conn = connection();
const publisher = loadWallet();
const { source } = apiBase();
mkdirSync(LOG_DIR, { recursive: true });

function toSmootherState(f: Feed): SmootherState | undefined {
  if (f.lastTs === 0) return undefined;
  return {
    spot: f.spot,
    ema: f.ema,
    lastTs: f.lastTs,
    pending: f.pendingCount > 0 ? { price: f.pending, count: f.pendingCount } : undefined,
  };
}

async function readFeed(mint: PublicKey) {
  const acc = await conn.getAccountInfo(feedPda(mint), "confirmed");
  if (!acc) throw new Error("feed account missing: run `npm run setup`");
  return decodeFeed(acc.data);
}

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9;

async function publishOne(symbol: string, mintStr: string) {
  const mint = new PublicKey(mintStr);
  const result = aggregate(mintStr, await withMeasuredDepth(mintStr, await fetchPools(mintStr), EXIT_DROP), source);
  const before = await readFeed(mint);

  const observedAt = Math.floor(Date.now() / 1000);
  if (observedAt <= before.lastTs) return { symbol, skipped: "no newer observation" };

  const preview = step(toSmootherState(before), result.priceUsd, observedAt, DEFAULT_SMOOTHER);
  const sig = await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      updateFeedIx(publisher.publicKey, mint, {
        priceWad: toWad(result.priceUsd),
        confWad: result.confidenceUsd > 0 ? toWad(result.confidenceUsd) : 0n,
        liquidityUsd: BigInt(Math.round(result.liquidityUsd)),
        exitDepthUsd: BigInt(Math.round(result.exitDepthUsd)),
        poolsUsed: Math.min(result.poolsUsed, 255),
        observedAt: BigInt(observedAt),
      }),
    ),
    [publisher],
    { commitment: "confirmed" },
  );

  const after = await readFeed(mint);
  const agrees = after.status === preview.status && close(after.spot, preview.spot) &&
    close(after.ema, preview.ema) && close(after.collateral, preview.collateral);

  const entry = {
    symbol,
    mint: mintStr,
    observedAt,
    aggregatePriceUsd: result.priceUsd,
    spot: after.spot,
    ema: after.ema,
    collateral: after.collateral,
    status: after.status,
    exitDepthUsd: after.exitDepthUsd,
    liquidityUsd: after.liquidityUsd,
    poolsUsed: after.poolsUsed,
    poolsRejected: result.poolsRejected.length,
    previewAgrees: agrees,
    signature: sig,
    source,
  };
  appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
  return entry;
}

const fmt = (n: number) => (n >= 1 ? n.toFixed(4) : n.toPrecision(5));

// On a flaky connection a fetch or a confirmation can wait forever and freeze the loop (seen 3 Dec).
// Give each feed a hard deadline so one stuck call can't stop the others or the next round.
const FEED_TIMEOUT_MS = Number(process.env.FEED_TIMEOUT_SEC ?? 50) * 1000;
const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s`)), ms).unref())]);

// Returns how many feeds the round wrote (or deliberately skipped); 0 means every one failed.
async function round(): Promise<number> {
  const results = await Promise.allSettled(DEMO_FEEDS.map((f) => withTimeout(publishOne(f.symbol, f.mint), FEED_TIMEOUT_MS)));
  const t = new Date().toISOString().slice(11, 19);
  results.forEach((r, i) => {
    const sym = DEMO_FEEDS[i].symbol.padEnd(9);
    if (r.status === "rejected") return console.log(`${t} ${sym} ERROR ${String(r.reason?.message ?? r.reason).replace(/api-key=[^&\s"]+/g, "api-key=***").slice(0, 160)}`);
    const e = r.value as any;
    if (e.skipped) return console.log(`${t} ${sym} skipped: ${e.skipped}`);
    console.log(
      `${t} ${sym} ${e.status.padEnd(14)} collateral $${fmt(e.collateral)}  spot $${fmt(e.spot)}  exit depth $${e.exitDepthUsd.toLocaleString("en-US")}` +
        (e.previewAgrees ? "" : "  !! PREVIEW MISMATCH"),
    );
  });
  return results.filter((r) => r.status === "fulfilled").length;
}

console.log(`Tailfeed publisher ${publisher.publicKey.toBase58()} · every ${INTERVAL_SEC}s · Data by Coingecko API (${source})`);
if (process.argv.includes("--once")) {
  await round();
  process.exit(0);
}
// Two watchdogs, both exit so publisher/run.sh starts a fresh process (new connection, new state):
// - a round that never finishes: nothing completes for 5 intervals.
// - rounds that finish but publish nothing: 3 in a row with every feed failing. On 3 Dec every send
//   expired ("block height exceeded") for over an hour while rounds kept finishing; a fresh process
//   fixed it at once. 3 rounds keeps feeds well inside the lenders' 10-minute staleness limit.
const MAX_EMPTY_ROUNDS = Number(process.env.MAX_EMPTY_ROUNDS ?? 3);
let emptyRounds = 0;
let lastRoundAt = Date.now();
setInterval(() => {
  if (Date.now() - lastRoundAt > INTERVAL_SEC * 5000) {
    console.log("no round finished in 5 intervals; exiting for a clean restart");
    process.exit(1);
  }
}, 15_000).unref();
for (;;) {
  const started = Date.now();
  const published = await round().catch((e) => (console.log("round failed:", e.message), 0));
  lastRoundAt = Date.now();
  emptyRounds = published > 0 ? 0 : emptyRounds + 1;
  if (emptyRounds >= MAX_EMPTY_ROUNDS) {
    console.log(`${emptyRounds} rounds in a row published nothing; exiting for a clean restart`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, Math.max(1000, INTERVAL_SEC * 1000 - (Date.now() - started))));
}
