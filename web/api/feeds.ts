// GET /api/feeds — the current state of every Tailfeed feed, read from devnet in one RPC call.

import type { IncomingMessage, ServerResponse } from "node:http";
import { PublicKey } from "@solana/web3.js";
import { DEMO_FEEDS, cached, decodeFeed, feedPda, rpc, safeError, send } from "./_lib.ts";

async function load() {
  const pdas = DEMO_FEEDS.map((f) => feedPda(new PublicKey(f.mint)));
  const infos = await rpc().getMultipleAccountsInfo(pdas, "confirmed");
  const now = Math.floor(Date.now() / 1000);
  return {
    now,
    feeds: DEMO_FEEDS.map((f, i) => {
      const acc = infos[i];
      if (!acc) return { symbol: f.symbol, mint: f.mint, feed: pdas[i].toBase58(), missing: true, ...(f.replay && { replay: f.replay }) };
      const d = decodeFeed(acc.data);
      return {
        symbol: f.symbol,
        mint: f.mint,
        feed: pdas[i].toBase58(),
        spot: d.spot,
        ema: d.ema,
        collateral: d.collateral,
        confidence: d.conf,
        status: d.status,
        pendingCount: d.pendingCount,
        liquidityUsd: d.liquidityUsd,
        exitDepthUsd: d.exitDepthUsd,
        poolsUsed: d.poolsUsed,
        lastTs: d.lastTs,
        ageSec: now - d.lastTs,
        lastSlot: d.lastSlot,
        publisher: d.publisher.toBase58(),
        ...(f.replay && { replay: f.replay }),
      };
    }),
  };
}

export default async function handler(_req: IncomingMessage, res: ServerResponse) {
  try {
    send(res, 200, await cached("feeds", 10_000, load), 10);
  } catch (e) {
    send(res, 502, { error: safeError(e) });
  }
}
