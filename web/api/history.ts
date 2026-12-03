// GET /api/history?symbol=INFINITE&limit=180 — recent FeedUpdated events for one feed, oldest first,
// rebuilt from the program's onchain event logs (no offchain database).

import type { IncomingMessage, ServerResponse } from "node:http";
import { PublicKey } from "@solana/web3.js";
import { cached, decodeEvents, feedPda, findFeed, query, rpc, safeError, send, type FeedEvent } from "./_lib.ts";

// Fetched one transaction per request, 8 at a time. The RPC plan allows about 10 requests a
// second (shared with the publisher), so more in flight only queue: measured 3 Dec, 40 transactions
// took 3.4 s at 8-10 in flight and 4.7 s at 20. JSON-RPC batches were slower still (10-18 s for
// 180), as the provider works through a batch one call at a time. The explorer asks for the last
// 40 first and the rest after, so a chart appears in a few seconds.
const CONCURRENCY = 8;
// A confirmed transaction never changes, so its decoded events are kept for as long as this
// server instance lives; a repeat load only fetches transactions published since.
const seen = new Map<string, FeedEvent[]>();
const SEEN_MAX = 5000;

async function load(mint: string, limit: number) {
  const conn = rpc();
  const sigs = (await conn.getSignaturesForAddress(feedPda(new PublicKey(mint)), { limit }, "confirmed"))
    .filter((s) => !s.err)
    .map((s) => s.signature);
  const todo = sigs.filter((s) => !seen.has(s));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, async () => {
    while (next < todo.length) {
      const sig = todo[next++];
      const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      // a transaction the node can't return yet is skipped this time and retried on the next load
      if (tx?.meta?.logMessages) seen.set(sig, decodeEvents(tx.meta.logMessages, sig));
    }
  }));
  if (seen.size > SEEN_MAX) for (const k of [...seen.keys()].slice(0, seen.size - SEEN_MAX)) seen.delete(k);
  const events = sigs.flatMap((s) => seen.get(s) ?? []);
  events.sort((a, b) => a.observedAt - b.observedAt);
  return { events };
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const q = query(req);
  const feed = findFeed(q.get("mint") ?? q.get("symbol"));
  if (!feed) return send(res, 404, { error: "unknown feed" });
  const limit = Math.min(Math.max(Number(q.get("limit")) || 180, 10), 500);
  try {
    // history only grows at the end, so a CDN copy a few minutes old is still a good chart: serve it
    // at once and refresh in the background
    send(res, 200, { symbol: feed.symbol, ...(await cached(`h:${feed.mint}:${limit}`, 30_000, () => load(feed.mint, limit))) }, 30, 3600);
  } catch (e) {
    send(res, 502, { error: safeError(e) });
  }
}
