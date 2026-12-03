// Minimal client for the Tailfeed Lend demo program.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { feedPda } from "../../publisher/src/program.ts";

export const LEND_PROGRAM_ID = new PublicKey("4MUprZtrMJFYjZkLXjJfuDrJiK6HK5iofNJFet6hcQwS");
export const USD6 = 1_000_000;
export const DECIMALS = 6;

// Public addresses of the devnet demo (mock mints, markets). No secrets in here.
export const DEVNET_FILE = new URL("../devnet.json", import.meta.url);
export type DemoMarket = { symbol: string; feedMint: string; collateralMint: string; market: string };
export type DevnetConfig = { borrowMint: string; markets: DemoMarket[] };
export const loadDevnet = (): DevnetConfig | undefined =>
  existsSync(DEVNET_FILE) ? JSON.parse(readFileSync(DEVNET_FILE, "utf8")) : undefined;
export const saveDevnet = (c: DevnetConfig) => writeFileSync(DEVNET_FILE, JSON.stringify(c, null, 2) + "\n");

const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, LEND_PROGRAM_ID)[0];
export const marketPda = (collateralMint: PublicKey) => pda(Buffer.from("market"), collateralMint.toBuffer());
export const collateralVaultPda = (market: PublicKey) => pda(Buffer.from("collateral_vault"), market.toBuffer());
export const borrowVaultPda = (market: PublicKey) => pda(Buffer.from("borrow_vault"), market.toBuffer());
export const positionPda = (market: PublicKey, owner: PublicKey) =>
  pda(Buffer.from("position"), market.toBuffer(), owner.toBuffer());

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const u64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u16 = (v: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const ix = (keys: TransactionInstruction["keys"], data: Buffer) =>
  new TransactionInstruction({ programId: LEND_PROGRAM_ID, keys, data });
const r = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const w = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const s = (pubkey: PublicKey, isWritable = false) => ({ pubkey, isSigner: true, isWritable });

export type Ctx = { collateralMint: PublicKey; feedMint: PublicKey; borrowMint: PublicKey };
const accts = (c: Ctx) => {
  const market = marketPda(c.collateralMint);
  return { market, feed: feedPda(c.feedMint), cv: collateralVaultPda(market), bv: borrowVaultPda(market) };
};

export function createMarketIx(admin: PublicKey, c: Ctx, ltvBps: number, maxFeedAgeSec: number) {
  const a = accts(c);
  return ix(
    [w(a.market), r(c.collateralMint), r(c.borrowMint), r(a.feed), w(a.cv), w(a.bv), s(admin, true),
      r(TOKEN_PROGRAM_ID), r(SystemProgram.programId)],
    Buffer.concat([disc("create_market"), u16(ltvBps), u32(maxFeedAgeSec)]),
  );
}

export function depositIx(owner: PublicKey, c: Ctx, userCollateral: PublicKey, amount: bigint) {
  const a = accts(c);
  return ix(
    [w(a.market), w(positionPda(a.market, owner)), w(a.cv), w(userCollateral), s(owner, true),
      r(TOKEN_PROGRAM_ID), r(SystemProgram.programId)],
    Buffer.concat([disc("deposit"), u64(amount)]),
  );
}

export function borrowIx(owner: PublicKey, c: Ctx, userBorrow: PublicKey, amount: bigint) {
  const a = accts(c);
  return ix(
    [w(a.market), w(positionPda(a.market, owner)), r(a.feed), r(c.collateralMint), w(a.bv), w(userBorrow),
      s(owner), r(TOKEN_PROGRAM_ID)],
    Buffer.concat([disc("borrow"), u64(amount)]),
  );
}

export function repayIx(owner: PublicKey, c: Ctx, userBorrow: PublicKey, amount: bigint) {
  const a = accts(c);
  return ix(
    [w(a.market), w(positionPda(a.market, owner)), w(a.bv), w(userBorrow), s(owner), r(TOKEN_PROGRAM_ID)],
    Buffer.concat([disc("repay"), u64(amount)]),
  );
}

export function withdrawIx(owner: PublicKey, c: Ctx, userCollateral: PublicKey, amount: bigint) {
  const a = accts(c);
  return ix(
    [w(a.market), w(positionPda(a.market, owner)), r(a.feed), r(c.collateralMint), w(a.cv), w(userCollateral),
      s(owner), r(TOKEN_PROGRAM_ID)],
    Buffer.concat([disc("withdraw"), u64(amount)]),
  );
}

export function quoteIx(c: Ctx, amount: bigint) {
  const a = accts(c);
  return ix([r(a.market), r(a.feed), r(c.collateralMint)], Buffer.concat([disc("quote"), u64(amount)]));
}

export type Quote = {
  naiveMaxDebt: number;
  collateralValueUsd: number;
  cappedValueUsd: number;
  positionMaxDebt: number;
  marketMaxDebt: number;
  marketRoom: number;
};

// Decode the program's return data from a simulated `quote`. All values in USD.
export function decodeQuote(b64: string): Quote {
  const b = Buffer.from(b64, "base64");
  const n = (i: number) => Number(b.readBigUInt64LE(i * 8)) / USD6;
  return {
    naiveMaxDebt: n(0), collateralValueUsd: n(1), cappedValueUsd: n(2),
    positionMaxDebt: n(3), marketMaxDebt: n(4), marketRoom: n(5),
  };
}

export type Position = { owner: PublicKey; market: PublicKey; collateral: bigint; debt: bigint };
export function decodePosition(d: Buffer): Position {
  return {
    owner: new PublicKey(d.subarray(8, 40)),
    market: new PublicKey(d.subarray(40, 72)),
    collateral: d.readBigUInt64LE(72),
    debt: d.readBigUInt64LE(80),
  };
}

// Lend program errors start at Anchor's custom offset 6000, in declaration order.
export const LEND_ERRORS = ["BadParams", "ZeroAmount", "OverBorrowLimit", "NotEnoughCollateral", "WouldBeUnderwater", "MathOverflow"];
