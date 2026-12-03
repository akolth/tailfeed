// GET /api/quote?symbol=INFINITE&usd=50000 — what the Tailfeed Lend program would let you borrow
// against `usd` worth of collateral (valued at spot), next to what a naive spot-price lender allows.
// It simulates the program's read-only `quote` instruction: nothing is signed or sent.

import type { IncomingMessage, ServerResponse } from "node:http";
import { PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { DECIMALS, decodeQuote, quoteIx } from "../../lend/src/client.ts";
import { SIM_PAYER, decodeFeed, devnet, feedPda, findFeed, query, rpc, safeError, send } from "./_lib.ts";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const q = query(req);
  const feed = findFeed(q.get("mint") ?? q.get("symbol"));
  const market = devnet.markets.find((m) => m.feedMint === feed?.mint);
  if (!feed || !market) return send(res, 404, { error: "unknown market" });
  const usd = Number(q.get("usd"));
  if (!(usd > 0 && usd <= 1e9)) return send(res, 400, { error: "usd must be between 0 and 1,000,000,000" });

  try {
    const conn = rpc();
    const ctx = { collateralMint: new PublicKey(market.collateralMint), feedMint: new PublicKey(feed.mint), borrowMint: new PublicKey(devnet.borrowMint) };

    // Size the deposit from the feed's spot, then simulate. If the feed updated in between, the
    // program priced it differently: retry once so the page's numbers agree with each other.
    let f, tokens = 0, sim, data: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const acc = await conn.getAccountInfo(feedPda(ctx.feedMint), "confirmed");
      if (!acc) return send(res, 502, { error: "feed account missing" });
      f = decodeFeed(acc.data);
      tokens = usd / f.spot;
      const amount = BigInt(Math.floor(tokens * 10 ** DECIMALS));
      const { blockhash } = await conn.getLatestBlockhash();
      const msg = new TransactionMessage({ payerKey: SIM_PAYER, recentBlockhash: blockhash, instructions: [quoteIx(ctx, amount)] }).compileToV0Message();
      sim = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true });
      data = (sim.value as any).returnData?.data?.[0];
      if (!data || Math.abs(decodeQuote(data).naiveMaxDebt * 2 - usd) <= usd * 0.001) break;
    }
    if (!data || !f || !sim) {
      const stale = sim?.value.logs?.some((l) => /FeedStale/.test(l));
      return send(res, 409, { error: stale ? "feed is older than the market allows; the lender refuses to quote" : "quote failed", logs: sim?.value.logs?.slice(-4) });
    }
    const m = await conn.getAccountInfo(new PublicKey(market.market), "confirmed");
    const marketDebtUsd = m ? Number(m.data.readBigUInt64LE(214)) / 1e6 : 0; // Market.total_debt
    send(res, 200, {
      symbol: feed.symbol,
      usd,
      tokens,
      spot: f.spot,
      collateral: f.collateral,
      exitDepthUsd: f.exitDepthUsd,
      status: f.status,
      feedAgeSec: Math.floor(Date.now() / 1000) - f.lastTs,
      market: market.market,
      ltvBps: 5000,
      marketDebtUsd,
      ...decodeQuote(data),
    });
  } catch (e) {
    send(res, 502, { error: safeError(e) });
  }
}
