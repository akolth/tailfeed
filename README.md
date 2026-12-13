# Tailfeed

**A price oracle for Solana's long tail that tells your protocol the price *and* how much of it you can actually sell.**

Live: **[tailfeed.xyz](https://tailfeed.xyz)** · Solana devnet · Data by [Coingecko API](https://www.coingecko.com/en/api)

Built for the Long Tail hackathon by Coingecko API × Superteam (Trading & Financial Markets track).

![The Tailfeed explorer: pool liquidity next to exit depth for every feed](docs/screenshots/feeds.jpg)

---

## The problem

Oracle networks cover a few hundred Solana tokens. Coingecko tracks millions. Everything in between, the long tail, has no onchain price, so lending, options and payment apps can't touch it.

A price alone wouldn't be enough anyway. Long-tail tokens live in one or two thin pools, and their numbers mislead:

| Token | Valuation | Dollars sellable before the price drops 5% |
|---|---|---|
| SI | $14.3M | $7.3K |
| baton | $5.6M | $7.0K |
| INFINITE | $388K | $996 |

*Coingecko API data, 1 Dec 2026 ([research/FINDINGS.md](research/FINDINGS.md)). Onchain pools only.*

Prices also jump 2–10× inside five minutes. On 30 Nov, INFINITE went 8.7× in one 5-minute candle on a pool holding $60K. A lender reading that price would have revalued INFINITE collateral 8.7× before anyone could check whether it held.

## What Tailfeed publishes

For each token, an onchain `Feed` account on Solana, updated every minute:

| Field | What it means |
|---|---|
| **Spot** | Liquidity-weighted median of the token's pools, with outlier and stale pools rejected |
| **Collateral price** | The lowest of spot, a ~30-minute average, and any fall still being confirmed. Slow to trust a pump, fast to respect a crash |
| **Exit depth** | Dollars that could be sold across the token's pools before the price drops 5% |
| **Status** | Accepted, or **held** by the circuit breaker: a move over 50% is only accepted after it holds for 3 updates |
| Liquidity, pools used, confidence, timestamp, publisher | Everything a consumer needs to decide whether to trust the update |

A lender values collateral at the collateral price and never above the exit depth, because that's all it could recover by selling.

## Try it

- **[Feeds](https://tailfeed.xyz)**: every feed, read live from devnet. Liquidity next to exit depth shows the gap.
- **INF replay**: the breaker demo. It replays INFINITE's real 30 Nov candles through the same onchain breaker, one every 5 minutes. In the 3 Dec run, the −59% crash counted at once, the 8.7× pump was held for two candles, and a one-candle +58% spike was dropped.

  ![The INF replay: the breaker holds the 8.7× pump for two candles while the collateral price takes the crash at once](docs/screenshots/replay-breaker.jpg)

  *Every point is an onchain update from the 3 Dec replay ([the update that confirmed the jump](https://explorer.solana.com/tx/5quiK5525uuSNFXV8ZwqZAqgLqoYCyuSf12YAdJ1Tf9DZHeRk62QHSAncExJ2FFHEUdqUPPTG9dNeZxHsejJeQVQ?cluster=devnet)).*
- **[Borrow](https://tailfeed.xyz/#/borrow)**: runs the lending program's read-only `quote` instruction against a live feed. It compares what a spot-price lender would lend with what Tailfeed Lend lends, as a ledger of haircuts.

  ![The Borrow page: $50,000 of INFINITE gets $25,000 from a spot-price lender and $92.50 from Tailfeed Lend](docs/screenshots/borrow.jpg)
- **[Method](https://tailfeed.xyz/#/method)**: every parameter and what it does.

## How Coingecko API is used

Coingecko API is the oracle's only market data source. Its onchain DEX endpoints supply:

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/{mint}/pools` | Every pool for a token, with price, liquidity and 24h volume: the input to each feed update |
| `/onchain/networks/solana/pools/{pool}/ohlcv/minute` | 5-minute candles: the breaker research and the replayed INFINITE episode |
| `/onchain/networks/solana/trending_pools`, `/new_pools` | Finding long-tail tokens to survey |
| `/onchain/networks/solana/pools/{pool}/trades` | Checking the exit-depth formula against the price impact of real trades |

Every update:
1. The aggregator reads all of the token's pools from Coingecko.
2. It drops pools under $5K liquidity or with under $100 traded in 24h; those are stale quotes, not markets.
3. It takes the liquidity-weighted median price and rejects pools more than 4 median absolute deviations away (never within 2%).
4. It measures exit depth across pools within 10% of the median. Constant-product pools use the exact formula: selling until the price is 5% lower always takes 1.3% of the pool. Concentrated-liquidity pools (Meteora DLMM, Orca, Raydium CLMM) are measured from their bins and ticks on mainnet.

"Data by Coingecko API" appears on every page of the site that shows its data.

## How Solana is used

Two Anchor programs on devnet:

- **Tailfeed oracle** [`4VknSN9b…LZfEwv`](https://explorer.solana.com/address/4VknSN9bJYo7FZfCB3Cas9WWZLMQPwQZo6Myg3LZfEwv?cluster=devnet) ([`programs/tailfeed`](programs/tailfeed)).
  - One `Feed` account per mint, at the PDA `["feed", mint]`.
  - `update_feed` accepts only allowed publishers and observations stamped close to now. It runs the circuit breaker and the ~30-minute EMA **onchain**, so the collateral price is computed by the program, not trusted from the publisher.
  - Each update emits a `FeedUpdated` event. The site rebuilds feed history from these, with no offchain database.
  - Other programs call `Feed::collateral_price(now, max_age)`, which fails if the feed is empty or stale, or `Feed::liquidatable_value_wad(amount, …)`, which returns value capped at exit depth.
- **Tailfeed Lend** [`4MUprZtr…6hcQwS`](https://explorer.solana.com/address/4MUprZtrMJFYjZkLXjJfuDrJiK6HK5iofNJFet6hcQwS?cluster=devnet) ([`programs/tailfeed-lend`](programs/tailfeed-lend)): a small lending market that reads a feed account directly.
  - Collateral is valued at the collateral price, capped at exit depth, at 50% LTV.
  - The whole market may lend at most exit depth × 50% against a token, across all borrowers.
  - Loans are refused if the feed is over 10 minutes old.
  - `quote` returns every step of that calculation without moving funds.

Reading a feed from your own Anchor program:

```rust
// Cargo.toml: tailfeed = { path = "../tailfeed", features = ["cpi"] }
use tailfeed::Feed;

#[derive(Accounts)]
pub struct Value<'info> {
    pub feed: Account<'info, Feed>, // owner checked: must belong to the Tailfeed program
}

let now = Clock::get()?.unix_timestamp;
let price_wad = ctx.accounts.feed.collateral_price(now, 600)?;                      // fails if stale
let value_wad = ctx.accounts.feed.liquidatable_value_wad(amount, decimals, now, 600)?; // capped at exit depth
```

The real tokens trade on mainnet, so on devnet each lend market uses a mock token that stands in for one real token and is priced by that token's live feed.

## Run it

Requires Node 23.6 or later (Node 24 LTS recommended), which runs the TypeScript directly with no build step. The Rust tests need Cargo. No API key is needed to try it: without one, the feed command uses Coingecko's public onchain API.

```bash
git clone https://github.com/akolth/tailfeed && cd tailfeed
npm ci
cp .env.example .env   # add COINGECKO_API_KEY; a free Helius devnet URL for SOLANA_RPC_URL helps
```

| Command | What it does |
|---|---|
| `npm run feed -- <mint>` | Price one token from Coingecko API and print every pool, kept or rejected, with the reason |
| `npm run web` | The explorer at http://localhost:5173, reading the live devnet feeds |
| `npm test` | Aggregator, exit-depth and breaker tests (TypeScript) |
| `cargo test` | The onchain breaker and lending math tests (Rust) |
| `npm run publish` | The publisher: one round per minute (needs a wallet allowed by the program's config) |
| `npm run replay -- --start` | Start a fresh breaker-demo replay feed and lend market |

The live feeds are published by [GitHub Actions](.github/workflows/publisher.yml), not a server or a laptop. Each run publishes every minute for just under six hours, and the next run is already queued, so the feeds stay fresh. You can see every run, with its log, in the repo's [Actions tab](https://github.com/akolth/tailfeed/actions/workflows/publisher.yml). Its wallet is a second publisher approved in the program's config, holding only devnet SOL for fees.

Publishing to the deployed programs needs the admin wallet. To run your own oracle:
1. Deploy both programs with Anchor and update the program IDs.
2. Run `npm run setup`, then `npm run lend:setup`.
3. Run `npm run publish`.

## Repository

```
aggregator/   price, confidence and exit depth from Coingecko API pool data (+ research scripts)
programs/     tailfeed (oracle) and tailfeed-lend (demo lender), Anchor
publisher/    pushes each feed onchain every minute; breaker-demo replay
lend/         client and devnet setup for the lending demo
web/          the explorer: static site + three API routes (feeds, history, quote)
research/     the survey and findings behind the design
.github/      the workflow that runs the publisher every minute
```

## Limits, honestly

- **One publisher.** The program accepts a list of publishers, but the demo runs one, so it's a trusted party. Several independent publishers, with the median taken across them, is the path to removing that.
- **Exit depth is an estimate** for concentrated-liquidity pools: it's measured from bins and ticks, but liquidity moves between reads. It only counts onchain pools, so tokens also listed on centralised exchanges have more real depth than shown.
- **The breaker trades speed for safety.** A real 8.7× move, like INFINITE's, is accepted two candles late. For a lender that's the point: it never revalues collateral upward on one candle.
- **Devnet only.** The prices are real; the lending market's tokens are mocks.

---

Data by Coingecko API. A devnet demo, not financial advice.
