import { PublicKey } from "@solana/web3.js";
import { connection, configPda, feedPda, DEMO_FEEDS } from "./program.ts";
const c = connection();
const cfg = await c.getAccountInfo(configPda());
console.log("config:", cfg ? `exists (${cfg.data.length} bytes)` : "missing");
for (const f of DEMO_FEEDS) console.log(f.symbol, (await c.getAccountInfo(feedPda(new PublicKey(f.mint)))) ? "feed exists" : "missing");
if (cfg) {
  const d = cfg.data;
  const n = d.readUInt32LE(40);
  const pubs = Array.from({ length: n }, (_, i) => new PublicKey(d.subarray(44 + 32 * i, 76 + 32 * i)).toBase58());
  console.log("admin:", new PublicKey(d.subarray(8, 40)).toBase58());
  console.log("publishers:", pubs.join(", ") || "none");
}
process.exit(0);
