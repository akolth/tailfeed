// One-time setup on devnet: create the config, allow the publisher, create the demo feeds.
// Safe to re-run: steps that already happened are skipped.
//   npm run setup

import { PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import {
  DEMO_FEEDS, configPda, connection, createFeedIx, feedPda, initializeIx, loadWallet, setPublishersIx,
} from "./program.ts";

const conn = connection();
const admin = loadWallet();
const send = (...ixs: Parameters<Transaction["add"]>) =>
  sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [admin], { commitment: "confirmed" });

console.log(`admin ${admin.publicKey.toBase58()}`);

if (!(await conn.getAccountInfo(configPda()))) {
  console.log("initialize:", await send(initializeIx(admin.publicKey)));
} else console.log("config exists");

const publisher = process.env.PUBLISHER_PUBKEY ? new PublicKey(process.env.PUBLISHER_PUBKEY) : admin.publicKey;
console.log("set_publishers:", await send(setPublishersIx(admin.publicKey, [publisher])));

for (const f of DEMO_FEEDS) {
  const mint = new PublicKey(f.mint);
  if (await conn.getAccountInfo(feedPda(mint))) { console.log(`${f.symbol}: feed exists`); continue; }
  console.log(`${f.symbol}: create_feed`, await send(createFeedIx(admin.publicKey, mint)));
}
process.exit(0); // close the websocket web3.js keeps open
