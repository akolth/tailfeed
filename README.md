# Tailfeed

A price oracle for Solana's long tail. Tailfeed turns every Solana pool Coingecko tracks for a token into one manipulation-resistant price, a confidence band and an **exit depth**: how many dollars you could sell before the price drops 5%. It publishes them onchain so lending, options and payment apps can support tokens that no oracle covers today.

Built for the Long Tail hackathon by Coingecko API × Superteam (1–15 Dec 2026). See [PLAN.md](PLAN.md).

## Try the aggregator

```bash
cp .env.example .env   # add your COINGECKO_API_KEY
npm run feed -- DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
```

Data by Coingecko API.
