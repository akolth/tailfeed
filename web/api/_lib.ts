// Shared server-side helpers for the explorer's API routes. Everything here runs on the server,
// so the RPC URL (which carries a private key) never reaches the browser.

import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Connection, PublicKey } from "@solana/web3.js";
import { DEMO_FEEDS, PROGRAM_ID, decodeFeed, feedPda } from "../../publisher/src/program.ts";
import { LEND_PROGRAM_ID } from "../../lend/src/client.ts";
import devnet from "../../lend/devnet.json" with { type: "json" };

export { DEMO_FEEDS, PROGRAM_ID, LEND_PROGRAM_ID, decodeFeed, feedPda, devnet };

// Any funded devnet account can pay for a simulated (never sent) transaction. This is the demo
// wallet's public address; no key is needed to simulate.
export const SIM_PAYER = new PublicKey("GnttBsp12jAxpHYugDnuTtTmkbdyne2AcPNDUVQoCvfJ");

let conn: Connection | undefined;
export const rpc = () => (conn ??= new Connection(process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com", "confirmed"));

// Mint is the unique key (tickers can collide); a ticker still works and finds the first match.
export const findFeed = (key: string | null) =>
  DEMO_FEEDS.find((f) => f.mint === key) ?? DEMO_FEEDS.find((f) => f.symbol.toLowerCase() === (key ?? "").toLowerCase());

export const query = (req: IncomingMessage) => new URL(req.url ?? "/", "http://local").searchParams;

export function send(res: ServerResponse, status: number, body: unknown, cacheSec = 0, staleSec = cacheSec * 4) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  if (cacheSec > 0 && status === 200) res.setHeader("cache-control", `public, s-maxage=${cacheSec}, stale-while-revalidate=${staleSec}`);
  res.end(JSON.stringify(body));
}

// Never let the RPC URL (and its key) leak through an error message.
export const safeError = (e: unknown) =>
  String((e as Error)?.message ?? e).replace(/https?:\/\/[^\s"']+/g, "<rpc>").slice(0, 200);

// Small in-memory cache so a burst of visitors costs one RPC round trip.
const cache = new Map<string, { at: number; value: Promise<unknown> }>();
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

// ---------- FeedUpdated events (emitted by update_feed, read back from transaction logs) ----------

const EVENT_DISC = createHash("sha256").update("event:FeedUpdated").digest().subarray(0, 8);
const STATUS = ["initialised", "accepted", "held", "confirmed-jump"] as const;
const u128 = (b: Buffer, o: number) => (Number(b.readBigUInt64LE(o)) + Number(b.readBigUInt64LE(o + 8)) * 2 ** 64) / 1e18;

export type FeedEvent = {
  observedAt: number;
  spot: number;
  ema: number;
  collateral: number;
  exitDepthUsd: number;
  status: (typeof STATUS)[number];
  signature: string;
};

export function decodeEvents(logs: string[], signature: string): FeedEvent[] {
  const out: FeedEvent[] = [];
  for (const line of logs) {
    if (!line.startsWith("Program data: ")) continue;
    const b = Buffer.from(line.slice(14), "base64");
    if (b.length < 8 + 32 + 48 + 8 + 1 + 8 || !b.subarray(0, 8).equals(EVENT_DISC)) continue;
    let o = 8 + 32;
    const spot = u128(b, o); o += 16;
    const ema = u128(b, o); o += 16;
    const collateral = u128(b, o); o += 16;
    const exitDepthUsd = Number(b.readBigUInt64LE(o)); o += 8;
    const status = STATUS[b.readUInt8(o)] ?? "initialised"; o += 1;
    const observedAt = Number(b.readBigInt64LE(o));
    out.push({ observedAt, spot, ema, collateral, exitDepthUsd, status, signature });
  }
  return out;
}
