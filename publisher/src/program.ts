// Minimal client for the Tailfeed program: PDAs, instruction encoding and Feed decoding.
// Hand-rolled Borsh so the publisher has one small dependency (@solana/web3.js).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
// written by `npm run replay -- --start`; null when no replay is running
import replayCfg from "../replay/current.json" with { type: "json" };

export const PROGRAM_ID = new PublicKey("4VknSN9bJYo7FZfCB3Cas9WWZLMQPwQZo6Myg3LZfEwv");
export const WAD = 10n ** 18n;

export const STATUS = ["initialised", "accepted", "held", "confirmed-jump"] as const;

export function rpcUrl() {
  return process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
}

export function connection() {
  return new Connection(rpcUrl(), "confirmed");
}

// The signing wallet. Defaults to the Solana CLI wallet; never stored in this repo.
export function loadWallet(path = process.env.PUBLISHER_KEYPAIR || `${homedir()}/.config/solana/id.json`) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

export const configPda = () => PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID)[0];
export const feedPda = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("feed"), mint.toBuffer()], PROGRAM_ID)[0];

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

// ---- tiny Borsh writer ----
class W {
  parts: Buffer[] = [];
  u8(v: number) { const b = Buffer.alloc(1); b.writeUInt8(v); this.parts.push(b); return this; }
  u16(v: number) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u32(v: number) { const b = Buffer.alloc(4); b.writeUInt32LE(v); this.parts.push(b); return this; }
  u64(v: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); this.parts.push(b); return this; }
  i64(v: bigint) { const b = Buffer.alloc(8); b.writeBigInt64LE(v); this.parts.push(b); return this; }
  u128(v: bigint) { this.u64(v & 0xffffffffffffffffn); return this.u64(v >> 64n); }
  key(k: PublicKey) { this.parts.push(k.toBuffer()); return this; }
  done() { return Buffer.concat(this.parts); }
}

export type ConfigParams = { maxJumpBps: number; confirmations: number; emaWindowSec: number };
export const DEFAULT_PARAMS: ConfigParams = { maxJumpBps: 5000, confirmations: 3, emaWindowSec: 1800 };

const ix = (keys: TransactionInstruction["keys"], data: Buffer) =>
  new TransactionInstruction({ programId: PROGRAM_ID, keys, data });

export function initializeIx(admin: PublicKey, p: ConfigParams = DEFAULT_PARAMS) {
  const data = new W().u16(p.maxJumpBps).u8(p.confirmations).u32(p.emaWindowSec).done();
  return ix(
    [
      { pubkey: configPda(), isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    Buffer.concat([disc("initialize"), data]),
  );
}

export function setPublishersIx(admin: PublicKey, publishers: PublicKey[]) {
  const w = new W().u32(publishers.length);
  for (const p of publishers) w.key(p);
  return ix(
    [
      { pubkey: configPda(), isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: false },
    ],
    Buffer.concat([disc("set_publishers"), w.done()]),
  );
}

export function createFeedIx(admin: PublicKey, mint: PublicKey) {
  return ix(
    [
      { pubkey: configPda(), isSigner: false, isWritable: false },
      { pubkey: feedPda(mint), isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    Buffer.concat([disc("create_feed"), new W().key(mint).done()]),
  );
}

export type FeedUpdate = {
  priceWad: bigint;
  confWad: bigint;
  liquidityUsd: bigint;
  exitDepthUsd: bigint;
  poolsUsed: number;
  observedAt: bigint;
};

export function updateFeedIx(publisher: PublicKey, mint: PublicKey, u: FeedUpdate) {
  const data = new W()
    .u128(u.priceWad).u128(u.confWad).u64(u.liquidityUsd).u64(u.exitDepthUsd).u8(u.poolsUsed).i64(u.observedAt)
    .done();
  return ix(
    [
      { pubkey: configPda(), isSigner: false, isWritable: false },
      { pubkey: feedPda(mint), isSigner: false, isWritable: true },
      { pubkey: publisher, isSigner: true, isWritable: false },
    ],
    Buffer.concat([disc("update_feed"), data]),
  );
}

// USD float -> wad bigint, exact enough for 1e-12 prices (string math avoids float scaling error).
export function toWad(x: number): bigint {
  if (!(x > 0) || !Number.isFinite(x)) throw new Error(`bad price ${x}`);
  const [int, frac = ""] = x.toFixed(18).split(".");
  return BigInt(int) * WAD + BigInt(frac.padEnd(18, "0").slice(0, 18));
}

export const fromWad = (w: bigint) => Number(w) / 1e18;

export type Feed = {
  mint: PublicKey;
  spot: number;
  ema: number;
  collateral: number;
  conf: number;
  pending: number;
  pendingCount: number;
  pendingDir: number;
  status: (typeof STATUS)[number];
  liquidityUsd: number;
  exitDepthUsd: number;
  poolsUsed: number;
  lastTs: number;
  lastSlot: number;
  publisher: PublicKey;
};

export function decodeFeed(data: Buffer): Feed {
  if (!data.subarray(0, 8).equals(createHash("sha256").update("account:Feed").digest().subarray(0, 8))) {
    throw new Error("not a Feed account");
  }
  let o = 8;
  const key = () => { const k = new PublicKey(data.subarray(o, o + 32)); o += 32; return k; };
  const u128 = () => { const v = data.readBigUInt64LE(o) + (data.readBigUInt64LE(o + 8) << 64n); o += 16; return v; };
  const u8 = () => data.readUInt8(o++);
  const i8 = () => data.readInt8(o++);
  const u64 = () => { const v = data.readBigUInt64LE(o); o += 8; return v; };
  const i64 = () => { const v = data.readBigInt64LE(o); o += 8; return v; };
  const mint = key();
  const spot = fromWad(u128()), ema = fromWad(u128()), collateral = fromWad(u128());
  const conf = fromWad(u128()), pending = fromWad(u128());
  const pendingCount = u8(), pendingDir = i8(), status = STATUS[u8()] ?? "initialised";
  const liquidityUsd = Number(u64()), exitDepthUsd = Number(u64()), poolsUsed = u8();
  const lastTs = Number(i64()), lastSlot = Number(u64());
  const publisher = key();
  return { mint, spot, ema, collateral, conf, pending, pendingCount, pendingDir, status, liquidityUsd, exitDepthUsd, poolsUsed, lastTs, lastSlot, publisher };
}

// Tokens the demo tracks: real Solana long-tail mints from research/survey.json, plus the breaker
// demo: a feed replaying a real episode (publisher/src/replay.ts). Its "mint" is a stand-in address.
export type DemoFeed = { symbol: string; mint: string; replay?: typeof replayCfg };
export const DEMO_FEEDS: DemoFeed[] = [
  { symbol: "INFINITE", mint: "daKZvBEvEvtnX5nhHjoNiuSTWQu5EFWBEJDPkZnm7or" },
  { symbol: "SI", mint: "DEW9dSN6QpWyNthphCpMmAbZP1Q4cEKR9xQXAri98WDP" },
  { symbol: "baton", mint: "Hg5Ja55T5wESq4vyFoiVCMeHXtGyVA69X2UHq8hgpump" },
  { symbol: "WOJAK", mint: "8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump" },
  { symbol: "Fartcoin", mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump" },
  ...(replayCfg ? [{ symbol: replayCfg.symbol, mint: replayCfg.mint, replay: replayCfg }] : []),
];

// Checked on load. Mints are the key everywhere, so they must be unique. Tickers may repeat (the
// explorer disambiguates them), but follow Metaplex's limit of 10 bytes so they fit the layout.
{
  const mints = new Set<string>();
  for (const f of DEMO_FEEDS) {
    if (mints.has(f.mint)) throw new Error(`DEMO_FEEDS: mint ${f.mint} is listed twice`);
    mints.add(f.mint);
    if (!f.symbol || Buffer.byteLength(f.symbol) > 10) throw new Error(`DEMO_FEEDS: symbol "${f.symbol}" must be 1-10 bytes`);
  }
}
