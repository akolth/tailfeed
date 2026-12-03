// One-time devnet setup for the lending demo. Safe to re-run.
//   npm run lend:setup
//
// Real long-tail tokens live on mainnet, so on devnet each market uses a mock token that stands in
// for one real token and is priced by that token's live Tailfeed feed. The borrow asset is a mock
// 6-decimal dollar ("tUSD"). All mints are controlled by the demo wallet.

import { PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { DEMO_FEEDS, connection, loadWallet } from "../../publisher/src/program.ts";
import {
  DECIMALS, USD6, borrowVaultPda, createMarketIx, loadDevnet, marketPda, saveDevnet,
  type DemoMarket, type DevnetConfig,
} from "./client.ts";

const LTV_BPS = 5_000; // lend up to 50% of the (capped) collateral value
const MAX_FEED_AGE_SEC = 600; // refuse feeds older than 10 minutes
const VAULT_FUNDING_USD = 1_000_000n;

const conn = connection();
const admin = loadWallet();
const opts = { commitment: "confirmed" as const };

const cfg: DevnetConfig = loadDevnet() ?? { borrowMint: "", markets: [] };

if (!cfg.borrowMint) {
  cfg.borrowMint = (await createMint(conn, admin, admin.publicKey, null, DECIMALS, undefined, opts)).toBase58();
  saveDevnet(cfg);
  console.log("tUSD mint", cfg.borrowMint);
}
const borrowMint = new PublicKey(cfg.borrowMint);

for (const f of DEMO_FEEDS) {
  let m: DemoMarket | undefined = cfg.markets.find((x) => x.symbol === f.symbol);
  if (!m) {
    const collateralMint = await createMint(conn, admin, admin.publicKey, null, DECIMALS, undefined, opts);
    m = { symbol: f.symbol, feedMint: f.mint, collateralMint: collateralMint.toBase58(), market: marketPda(collateralMint).toBase58() };
    cfg.markets.push(m);
    saveDevnet(cfg);
    console.log(`${f.symbol}: mock mint ${m.collateralMint}`);
  }
  const ctx = { collateralMint: new PublicKey(m.collateralMint), feedMint: new PublicKey(f.mint), borrowMint };
  const market = new PublicKey(m.market);
  if (!(await conn.getAccountInfo(market))) {
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(createMarketIx(admin.publicKey, ctx, LTV_BPS, MAX_FEED_AGE_SEC)), [admin], opts);
    console.log(`${f.symbol}: market ${m.market} (${sig.slice(0, 16)}…)`);
    await mintTo(conn, admin, borrowMint, borrowVaultPda(market), admin, VAULT_FUNDING_USD * BigInt(USD6), [], opts);
    console.log(`${f.symbol}: vault funded with ${VAULT_FUNDING_USD.toLocaleString()} tUSD`);
  } else console.log(`${f.symbol}: market exists`);
}

// The demo wallet's own tUSD account, for borrowing into.
await getOrCreateAssociatedTokenAccount(conn, admin, borrowMint, admin.publicKey, false, "confirmed", opts);
console.log("done; addresses saved to lend/devnet.json");
process.exit(0);
