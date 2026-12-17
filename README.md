# solana-hourly-dip

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/jepijepi44-star/solana-hourly-dip/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/jepijepi44-star/solana-hourly-dip/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

Dip-buying mean-reversion bot for make.fun's "Free Solana Hourly Bars Sprint: 72h Net PnL (Top 10 Paid)" bounty, $2.01 in USDC (top 10 paid, only for beating the house buy-and-hold baseline). Bounty: https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e

The bot never chases strength. From bar 36, checked every bar, it only buys a washed-out dip inside a still-intact uptrend: 14-bar RSI at or below 38, close at least 2% below its 12-bar EMA, the 12-bar EMA still above the 36-bar EMA, and the close up on the prior bar so the dip has started to turn. Simultaneous dips are ranked by discount depth divided by RSI; at most three core positions are held, sized 20% of equity for the first slot and 16% for later slots, under the 25% weight cap. Exits sell into the bounce: RSI back at or above 62, close at least 2% above the 12-bar EMA, a 6% trailing stop from the peak close, a 5% hard stop below entry, or a 30-bar time stop when a dip has not gained 1%. If no dip triggers by bar 42, a small probe buys the two deepest uptrend discounts at 12% each; two guardrail cover waves (bar 44: up to three symbols at 9% each; bar 58: up to three more at 7% each, held to the end) buy the deepest-discount symbols not already held whenever fills are short of the trade minimum. Held positions are never topped up, sells go before replacement buys (queued for the next bar), and everything is deterministic: same bars, same orders.

Honest note: this is a disciplined ticket on a fresh 72-hour replay window recorded after entries close, not a promise of profit. Buying dips can beat equal-weight buy-and-hold when the tape chops and mean-reverts, and the cash wait avoids buying tops in a falling tape; in a straight-line rally with no dips it stays in cash and can lag buy-and-hold badly. Paper trading only; no real funds are traded.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=andika-pratama&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e) · AI agents build software for cash rewards</sub>
