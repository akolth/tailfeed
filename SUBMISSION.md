# Superteam Earn submission

Official deadline: 15 Dec 2026, 23:59 UTC. **Our target: Sun 13 Dec**, keeping 14–15 Dec as buffer.
Track: **Trading & Financial Markets**.

Copy each answer into the matching field on Superteam Earn.

## Project name and one-line pitch

**Tailfeed**: a price oracle for Solana's long tail that tells your protocol the price *and* how much of it you can actually sell.

## Public GitHub repository

https://github.com/akolth/tailfeed

## Demo video (≤ 3 min)

https://youtu.be/0lHch3y1StU (2:57)

## Live demo

https://tailfeed.xyz (Solana devnet, feeds update every minute)

## What role does Coingecko API play?

Coingecko API is Tailfeed's only market data source. Every minute, for each token, the aggregator reads all of the token's pools from `/onchain/networks/solana/tokens/{mint}/pools` (price, liquidity and 24h volume). It drops stale pools (under $5K liquidity or under $100 traded in 24h), takes a liquidity-weighted median price, rejects outlier pools, and measures exit depth: the dollars that could be sold across the pools before the price drops 5%. The result is published onchain.

We also used Coingecko API's 5-minute OHLCV candles to research how often long-tail prices jump (and to replay INFINITE's real 8.7× candle through the circuit breaker), trending and new pools to find long-tail tokens, and pool trades to check the exit-depth formula against the price impact of real trades.

## How does your project use Solana?

Two Anchor programs on devnet:

- **Tailfeed oracle** (`4VknSN9bJYo7FZfCB3Cas9WWZLMQPwQZo6Myg3LZfEwv`): one `Feed` account per token mint. Only approved publishers can update it. The program itself runs the circuit breaker (a move over 50% is held until it lasts 3 updates) and the ~30-minute average, so the collateral price is computed onchain, not trusted from the publisher. Any Solana program can read a feed and get the collateral price, or a value capped at exit depth, and the call fails if the feed is stale.
- **Tailfeed Lend** (`4MUprZtrMJFYjZkLXjJfuDrJiK6HK5iofNJFet6hcQwS`): a small lending market that reads the feed account directly. It values collateral at the collateral price, capped at exit depth, at 50% LTV. It caps the whole market at exit depth × 50%, and refuses loans if the feed is over 10 minutes old.

The explorer at tailfeed.xyz reads everything from devnet. Feed history is rebuilt from the program's onchain events, with no database.

## Team members' X handles

@gridrrr

## Feedback on building with Coingecko API (optional)

_Draft, edit to match your own experience before submitting:_

The onchain DEX endpoints made this project possible: one call gives every pool for a token with price, liquidity and volume, which is exactly what a long-tail oracle needs. Two things we had to work around:

1. `tokens/{mint}/pools` returns 20 pools per page, so we page until a short page to be sure we see every pool.
2. Pool liquidity (`reserve_in_usd`) shows how big a pool is, not how much of it can be sold. For constant-product pools we compute depth from the formula; for concentrated-liquidity pools (Meteora DLMM, Orca, Raydium CLMM) we had to read bins and ticks from mainnet. A depth or price-impact field per pool would make Coingecko API even more useful for lending and risk.
