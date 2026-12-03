# Tailfeed — a price oracle for Solana's long tail

*Working name. Long Tail hackathon (Coingecko API × Superteam), build window 1–15 Dec 2026, deadline 15 Dec 23:59 UTC.*

## The one-line pitch

Oracle networks such as Pyth cover a few hundred tokens and Coingecko covers 52M+. Tailfeed brings Coingecko's long-tail data onchain as a price you can actually exit at, so Solana lending, options and payment apps can safely support tokens they can't touch today.

## Why this wins

- **On theme:** the hackathon is called *Long Tail*, and this is literally long-tail data turned into Solana infrastructure.
- **Not a starter build:** the four reference builds are a wallet tracker, a portfolio agent, a screener and a tokenized-stock tracker. None of them write anything onchain.
- **Strong answers to the two judging questions:**
  - *What role does Coingecko API play?* It is the oracle's data source: every pool, its liquidity and its price.
  - *How does it use Solana?* An onchain program that other programs read.
- **A real insight, not just a pipe:** most oracles publish a price. Tailfeed also publishes **exit depth**, meaning how many dollars of the token you could sell before the price drops 5%. For long-tail tokens, the market price is meaningless if nobody can actually sell at it.

## What we build

### 1. Aggregator (TypeScript, offchain)
For each token mint:
1. Fetch every Solana pool for the token from Coingecko (`/onchain/networks/solana/tokens/{mint}/pools`).
2. Read the token's USD price from the correct side of each pool (the token can be base or quote).
3. Drop pools under a minimum liquidity floor (default $5k).
4. **Price** is the median of pool prices, weighted by liquidity. A thin pool can't move it.
5. Reject pools priced too far from that median (more than a set number of median absolute deviations), then recompute.
6. **Confidence** is how widely the remaining pools' prices spread, weighted by liquidity.
7. **Exit depth** is the estimated dollars you could sell before a 5% price drop, summed across pools. It's a constant-product approximation, labelled as an estimate.
8. Sign the result and post it to the program.

### 2. Onchain program (Anchor)
- A `Feed` account per mint (address derived from `["feed", mint]`). It holds the price, decimal exponent, confidence, liquidity, exit depth, number of pools used, publish time and publisher.
- `Config` holds the list of allowed publishers. There is one publisher for the hackathon; the design allows several, with the median taken across them.
- `update` checks:
  - the signer is an allowed publisher
  - the timestamp only moves forward
  - a **circuit breaker** blocks jumps bigger than the set percentage unless the new price holds over several consecutive updates
- A read helper that other programs call: `get_price(feed, max_age, max_conf)`. It fails if the price is stale or too uncertain.

### 3. Demo app: a lending market that knows how liquid your collateral is
- A tiny lending program on devnet:
  - you deposit a long-tail token and borrow USDC
  - **The amount you can borrow is capped by exit depth, not just price.** If the collateral can't be sold for what it's worth, you can't borrow against it.
- The devnet collateral is a mock token whose feed mirrors a real mainnet long-tail token, because devnet has no real long-tail tokens.

### 4. Feed explorer (web)
- Search any Solana token and see the Tailfeed price, the pools behind it, which pools were rejected and why, and the exit depth.
- **The money shot for the demo video:** a chart of the oracle price against a naive single-pool price during a real thin-pool pump. It shows the naive price would have let someone borrow against fake value.
- Shows "Data by Coingecko API" wherever its data appears, as the rules require.

## Plan: submit on Sat 13 Dec, two days early

Decided 1 Dec: submit on **13 Dec** and keep 14–15 Dec as buffer. The official deadline is 15 Dec, 23:59 UTC.

| Date | Goal | Status |
|---|---|---|
| Mon 1 Dec | Register, API key, toolchain, aggregator, research, visuals, first threads | ✅ done |
| Tue 2 Dec | Post Thread 1. Finish Anchor install, scaffold the Solana program | ✅ program built |
| Wed 3 Dec | Post Thread 2. **Onchain program:** Config, Feed, update with circuit breaker | ✅ done |
| Thu 4 Dec | Program tests; read helper for other programs; **deploy to devnet** | ✅ deployed 2 Dec; 5 feeds created |
| Fri 5 Dec | **Publisher:** pushes live feeds to devnet every ~30s | ✅ live 3 Dec, every 60s from the Mac |
| Sat 6 – Mon 8 Dec | **Demo lending program:** borrow limit set by exit depth; end-to-end on devnet | ✅ done 3 Dec: 5 markets on devnet |
| Tue 9 – Wed 10 Dec | **Website:** feed explorer and lending demo screen | Built 3 Dec (`npm run web`, localhost:5173); hosting still to do |
| Thu 11 Dec | README in the required format, screenshots and GIFs, repo goes public. **Move the publisher to GitHub Actions** (every 5 min, own low-balance publisher wallet, CoinGecko key and wallet as encrypted secrets) so feeds stay live through judging on 22 Dec | |
| Fri 12 Dec | Record the 3-minute demo video; fill in SUBMISSION.md | |
| **Sat 13 Dec** | **Submit on Superteam Earn** | |
| Sun 14 – Mon 15 Dec | Buffer only. Fix anything that breaks, and update the submission if Earn allows edits | |

**If we fall behind, cut in this order:** website polish first, then the lending UI (show it from the command line). Never cut the onchain program, the publisher or the README.

## Track
**Trading & Financial Markets.** Its judging lens is "are the numbers right, and is the risk handled?" The README must include setup steps, `.env.example`, a "How Coingecko API is used" section, a "How Solana is used" section and 2–4 screenshots or GIFs.

## Rules we must not break
- **Never commit the API key.** Keep it in `.env`; commit `.env.example` only. A leaked key is disqualifying.
- Repo must be public by submission.
- "Data by Coingecko API" attribution on every screen that shows its data.
- Build our own idea. Don't reskin the starter recipes.

## Submission checklist
- [ ] Public GitHub repo
- [ ] Demo video ≤ 3 min (YouTube, Loom or X), viewable by link
- [ ] Project name + one-line pitch
- [ ] What role Coingecko API plays
- [ ] How the project uses Solana
- [ ] Team members' X handles
- [ ] (Optional) Feedback on building with Coingecko API

## Honest risks
- **Trust:** one publisher means one trusted party. Say so, and show the multi-publisher path. Switchboard On-Demand is a possible decentralised route after the hackathon.
- **Exit depth is approximate** for concentrated-liquidity pools. Label it as an estimate and pick a conservative haircut.
- **Toolchain time:** Anchor setup can eat a day. Do it on day 1.
