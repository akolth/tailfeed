// Repay a demo position's whole debt, so the market's room resets for the next demo.
//   npm run lend:repay -- INFINITE

import { PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { connection, loadWallet } from "../../publisher/src/program.ts";
import { USD6, decodePosition, loadDevnet, positionPda, repayIx } from "./client.ts";

const [symbol = "INFINITE"] = process.argv.slice(2);
const conn = connection();
const user = loadWallet();
const cfg = loadDevnet();
const m = cfg?.markets.find((x) => x.symbol.toLowerCase() === symbol.toLowerCase());
if (!cfg || !m) throw new Error(`no market for ${symbol}`);
const ctx = { collateralMint: new PublicKey(m.collateralMint), feedMint: new PublicKey(m.feedMint), borrowMint: new PublicKey(cfg.borrowMint) };

const acc = await conn.getAccountInfo(positionPda(new PublicKey(m.market), user.publicKey));
const debt = acc ? decodePosition(acc.data).debt : 0n;
if (debt === 0n) {
  console.log(`${m.symbol}: nothing owed`);
} else {
  const userBorrow = getAssociatedTokenAddressSync(ctx.borrowMint, user.publicKey);
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(repayIx(user.publicKey, ctx, userBorrow, debt)), [user], { commitment: "confirmed" });
  console.log(`${m.symbol}: repaid $${(Number(debt) / USD6).toFixed(2)}  tx ${sig}`);
}
process.exit(0);
