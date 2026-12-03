// End-to-end borrow on devnet, with a naive oracle's answer next to Tailfeed's.
//   npm run lend:demo -- INFINITE 50000     # deposit $50k (at live price) of mock INFINITE
//
// Steps: mint mock collateral worth `usd` at the live Tailfeed price, deposit it, quote, try to
// borrow what a naive spot-price lender would allow (the program must refuse), then borrow the
// Tailfeed limit (the program must accept).

import { PublicKey, Transaction, TransactionMessage, VersionedTransaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { connection, decodeFeed, feedPda, loadWallet } from "../../publisher/src/program.ts";
import {
  DECIMALS, LEND_ERRORS, USD6, borrowIx, decodePosition, decodeQuote, depositIx, loadDevnet, positionPda, quoteIx,
} from "./client.ts";

const [symbol = "INFINITE", usdArg = "50000"] = process.argv.slice(2);
const conn = connection();
const user = loadWallet();
const opts = { commitment: "confirmed" as const };
const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const price = (n: number) => `$${n >= 1 ? n.toFixed(4) : n.toPrecision(5)}`;

const cfg = loadDevnet();
const m = cfg?.markets.find((x) => x.symbol.toLowerCase() === symbol.toLowerCase());
if (!cfg || !m) throw new Error(`no market for ${symbol}: run npm run lend:setup`);
const ctx = { collateralMint: new PublicKey(m.collateralMint), feedMint: new PublicKey(m.feedMint), borrowMint: new PublicKey(cfg.borrowMint) };
const market = new PublicKey(m.market);

const feed = decodeFeed((await conn.getAccountInfo(feedPda(ctx.feedMint)))!.data);
const ageSec = Math.floor(Date.now() / 1000) - feed.lastTs;
console.log(`${m.symbol} feed: spot ${price(feed.spot)}, collateral ${price(feed.collateral)}, exit depth ${usd(feed.exitDepthUsd)}, ${ageSec}s old`);

// 1. Mint mock collateral worth `usd` at the live spot price, and deposit it (0 = use the existing position).
const userCollateral = (await getOrCreateAssociatedTokenAccount(conn, user, ctx.collateralMint, user.publicKey, false, "confirmed", opts)).address;
const userBorrow = (await getOrCreateAssociatedTokenAccount(conn, user, ctx.borrowMint, user.publicKey, false, "confirmed", opts)).address;
if (Number(usdArg) > 0) {
  const tokens = Number(usdArg) / feed.spot;
  const amount = BigInt(Math.floor(tokens * 10 ** DECIMALS));
  await mintTo(conn, user, ctx.collateralMint, userCollateral, user, amount, [], opts);
  const depSig = await sendAndConfirmTransaction(conn, new Transaction().add(depositIx(user.publicKey, ctx, userCollateral, amount)), [user], opts);
  console.log(`deposited ${Math.round(tokens).toLocaleString()} mock ${m.symbol} (${usd(Number(usdArg))} at spot)  tx ${depSig}`);
}

// 2. Quote the whole position (simulated, nothing signed).
const pos = decodePosition((await conn.getAccountInfo(positionPda(market, user.publicKey)))!.data);
const { blockhash } = await conn.getLatestBlockhash();
const quoteMsg = new TransactionMessage({ payerKey: user.publicKey, recentBlockhash: blockhash, instructions: [quoteIx(ctx, pos.collateral)] }).compileToV0Message();
const sim = await conn.simulateTransaction(new VersionedTransaction(quoteMsg), { sigVerify: false, replaceRecentBlockhash: true });
const rd = (sim.value as any).returnData?.data?.[0];
if (!rd) throw new Error(`quote failed: ${JSON.stringify(sim.value.err)} ${sim.value.logs?.slice(-3).join(" | ")}`);
const q = decodeQuote(rd);
const owed = Number(pos.debt) / USD6;
console.log(`\nposition: ${(Number(pos.collateral) / 10 ** DECIMALS).toLocaleString("en-US", { maximumFractionDigits: 0 })} tokens, owes ${usd(owed)}`);
console.log(`  naive lender (spot x LTV, no cap)    ${usd(q.naiveMaxDebt)}`);
console.log(`  value at Tailfeed collateral price   ${usd(q.collateralValueUsd)}`);
console.log(`  capped by exit depth                 ${usd(q.cappedValueUsd)}`);
console.log(`  Tailfeed borrow limit (x LTV)        ${usd(q.positionMaxDebt)}`);
console.log(`  market-wide limit / room left        ${usd(q.marketMaxDebt)} / ${usd(q.marketRoom)}`);

const room = Math.min(q.positionMaxDebt - owed, q.marketRoom);

// 3. Try the naive amount: the program must refuse.
const naiveAsk = BigInt(Math.floor((q.naiveMaxDebt - owed) * USD6));
if (naiveAsk > BigInt(Math.floor(room * USD6))) {
  try {
    await sendAndConfirmTransaction(conn, new Transaction().add(borrowIx(user.publicKey, ctx, userBorrow, naiveAsk)), [user], opts);
    console.log(`\n!! borrowing ${usd(Number(naiveAsk) / USD6)} was accepted; it should not have been`);
  } catch (e: any) {
    const hex = /custom program error: 0x([0-9a-f]+)/i.exec(String(e?.message ?? e) + (e?.logs ?? []).join(" "))?.[1];
    const name = hex ? LEND_ERRORS[parseInt(hex, 16) - 6000] ?? `0x${hex}` : "rejected";
    console.log(`\nask for the naive ${usd(Number(naiveAsk) / USD6)}  ->  refused (${name})`);
  }
}

// 4. Borrow what Tailfeed allows: the program must accept.
const ask = BigInt(Math.floor(room * USD6 * 0.999)); // a hair under, so a price tick between quote and borrow can't flip it
if (ask > 0n) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(borrowIx(user.publicKey, ctx, userBorrow, ask)), [user], opts);
  console.log(`ask for ${usd(Number(ask) / USD6)}  ->  borrowed  tx ${sig}`);
} else console.log("no room left to borrow against this collateral");

console.log("\nData by Coingecko API · prices from Tailfeed devnet feeds");
process.exit(0);
