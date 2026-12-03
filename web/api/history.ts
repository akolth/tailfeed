// GET /api/history?symbol=INFINITE&limit=180 — recent FeedUpdated events for one feed, oldest first,
// rebuilt from the program's onchain event logs (no offchain database).

import type { IncomingMessage, ServerResponse } from "node:http";
import { PublicKey } from "@solana/web3.js";
import { cached, decodeEvents, feedPda, findFeed, query, rpc, safeError, send, type FeedEvent } from "./_lib.ts";

const CHUNK = 30; // transactions per batched RPC request; batches run in parallel

async function load(mint: string, limit: number) {
  const conn = rpc();
  const sigs = (await conn.getSignaturesForAddress(feedPda(new PublicKey(mint)), { limit }, "confirmed"))
    .filter((s) => !s.err)
    .map((s) => s.signature);
  const parts: string[][] = [];
  for (let i = 0; i < sigs.length; i += CHUNK) parts.push(sigs.slice(i, i + CHUNK));
  const events: FeedEvent[] = [];
  const batches = await Promise.all(parts.map((part) =>
    conn.getTransactions(part, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })));
  batches.forEach((txs, b) => txs.forEach((tx, j) =>
    tx?.meta?.logMessages && events.push(...decodeEvents(tx.meta.logMessages, parts[b][j]))));
  events.sort((a, b) => a.observedAt - b.observedAt);
  return { events };
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const q = query(req);
  const feed = findFeed(q.get("mint") ?? q.get("symbol"));
  if (!feed) return send(res, 404, { error: "unknown feed" });
  const limit = Math.min(Math.max(Number(q.get("limit")) || 180, 10), 500);
  try {
    send(res, 200, { symbol: feed.symbol, ...(await cached(`h:${feed.mint}:${limit}`, 30_000, () => load(feed.mint, limit))) }, 30);
  } catch (e) {
    send(res, 502, { error: safeError(e) });
  }
}
