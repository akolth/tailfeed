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
