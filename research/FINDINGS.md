# Research findings, 1 Dec 2026

Data: Coingecko API (Pro, onchain endpoints). 24 Solana tokens taken from top, trending and new pools, plus 5-minute candles for their pools over the last ~3.5 days. Raw data: `survey.json`, `divergences.json`, `cap-vs-exit.json`. Scripts: `aggregator/src/survey.ts`, `aggregator/src/hunt.ts`.

## 1. Most of the long tail lives in a single pool
- 8 of the 16 tokens we could price had only one pool above $5k liquidity, usually a PumpSwap pool. The other 8 tokens failed outright: no pool had $5k.
- **So a cross-pool median is not enough.** For single-pool tokens, the defences that matter are **time-smoothing** and **exit depth**.

## 2. Long-tail prices move 2–10x inside five minutes
- We found 67 cases of a token's main pool spiking more than 30% within one 5-minute candle.
- **INFINITE, 30 Nov, 14:15 UTC:** the price went from $0.000018 to a $0.000180 high in five minutes, with $227k traded through a pool holding only $60k.
- **KRUSTY:** +342% in five minutes, with $462k traded through a $9k pool.
- **Honest note:** the INFINITE spike was not manipulation. It was a real pump that held, and the price is higher today. Even so, any lending app reading that price would have revalued INFINITE collateral about 10x within one candle.

## 3. Cross-pool divergence is mostly stale pools, not attacks
- We found 388 candles where one pool's price sat more than 5% away from the other pools' combined price.
- The large ones were nearly all pools with close to zero volume, quoting an old price.
- **Fix applied:** the aggregator now ignores pools with less than $100 traded in 24h.

## 4. The headline: valuation vs what you can actually sell

| Token | Valuation | Exit depth (before a 5% drop) | Ratio |
|---|---|---|---|
| SI | $14.3M | $7.3k | 1,974x |
| SICLA | $1.3M | $1.1k | 1,149x |
| baton | $5.6M | $7.0k | 794x |
| KarenBench | $531k | $741 | 716x |
| INFINITE | $388k | $996 | 390x |

**Caveat:** Tailfeed counts onchain pools only. Tokens that also trade on centralised exchanges, such as TRUMP and ZEC, have more real depth than this shows, so their ratios are overstated. For pure-onchain long-tail tokens the ratio is fair, and it's the story: **a $14M token where $7k of selling moves the price 5%.**

## What this changes in the design
1. **Publish exit depth as a first-class field.** It's the thing no other oracle gives you. The demo lending app caps borrowing by exit depth.
2. **Add time-smoothing.** Publish an exponential moving average (EMA) of roughly 30 minutes alongside the spot price. Lending apps value collateral at min(spot, EMA), the conservative choice also used by mature Solana lenders.
3. **Circuit breaker stays.** A jump bigger than the set percentage needs to hold over several consecutive updates.
4. **Ignore stale pools.** Done.

## Demo video angle
Don't claim "we caught a manipulation". Say this instead: *"INFINITE went 10x in five minutes on a $60k pool. Was that price real? Partly. But only $1k of it could actually be sold. Tailfeed tells your protocol both numbers."*

## Exit depth: formula vs measurement (3 Dec)

Every feed showed exit depth = 1.3% of pool liquidity. That is exact for constant-product pools
(pumpswap, Raydium AMM/CPMM): selling until the price is 5% lower always takes
(1/sqrt(0.95) - 1) / 2 = 1.3% of a balanced pool. It has no basis for concentrated-liquidity pools
(Coingecko dex ids `meteora` = Meteora DLMM, `orca` = Whirlpools, `raydium-clmm`), which hold a large
share of liquidity for some feeds:

| Token | Concentrated-liquidity share (pools >= $5k) |
|---|---|
| INFINITE | 0% (pumpswap only) |
| WOJAK | ~9% |
| Fartcoin | ~17% |
| baton | ~37% |
| SI | ~40% |

Also found: graduated tokens still list their pump.fun bonding curve with reserves (INFINITE: $5.5k)
although it no longer trades. These should be excluded.

**Tried and rejected: impact measured from trades.** `aggregator/src/depth-probe.ts` regresses the
change in each pool's SOL price between trades on signed trade size (Coingecko `/pools/{pool}/trades`,
300 trades). On constant-product pools, where the right answer is known, it overstated depth by
1.1x to 2.9x every time, and on small pools it ranged 0.04x to 50x. Arbitrage pulls the price back
between trades, so impact looks smaller than it is. Overstating depth is the unsafe direction for a
lender, so this is not used.

**Next:** compute depth for concentrated pools from their onchain state on mainnet (DLMM bins,
Whirlpool / CLMM liquidity and ticks), keep the exact formula for constant-product pools.

**Done (3 Dec):** `aggregator/src/depth.ts` measures concentrated pools from mainnet state (decoder chosen
by the pool account's owner program). Decode check (`npm run depth -- <mint>`): implied pool prices
within 1.6% of Coingecko's for every DLMM, Whirlpool and Raydium CLMM pool. Per-pool measured/formula
ranged 0.02x (liquidity parked away from the price) to 71x (tight 5 bps DLMM bins). Feed totals moved
from 1.30% of liquidity everywhere to INFINITE 1.30%, WOJAK 1.55%, SI 1.58%, Fartcoin 1.84%, baton 2.15%.

## Exit depth jumping between rounds (fixed 3 Dec)

Over 180 rounds SI's pool count swung between 1 and 8 and exit depth with it: 37 jumps of more than
25%, a median of $7.2k with 2 pools against $15.8k with 7. The cause was the price outlier band
(4 × MAD, at least 2%) doubling as the depth filter. SI's second-biggest pool (SI/SOL, $287k
liquidity, $663k traded a day) sits about 3% from the median and crossed the band from round to round.

Exit depth asks a different question from price: could you sell into this pool? So depth now has its
own band of 10%. Pools inside the price band set the price and count for depth, pools between 2% and
10% count only for liquidity and depth, and pools beyond 10% (mostly pairs against thin meme quote
tokens, 10–14% off for SI) count for neither. Smoothing was rejected: it hides the jump and delays
real falls. In the first 7 rounds after the change SI held at 7 pools and about $18.9k.

Remaining smaller effect: the first round after a publisher restart can fall back to the formula for
concentrated pools (mainnet reads rate-limited at startup), so that one round reads low.
