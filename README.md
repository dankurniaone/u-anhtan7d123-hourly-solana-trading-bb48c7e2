# Hourly Solana Trading Bot

Entry for the make.fun bounty [Hourly Solana Trading Bot Sprint (Dec 26)](https://make.fun/competitions/u-anhtan7d123-hourly-solana-trading-bb48c7e2).

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/competitions/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/dankurniaone/u-anhtan7d123-hourly-solana-trading-bb48c7e2/rank.svg)](https://make.fun/competitions/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/dankurniaone/u-anhtan7d123-hourly-solana-trading-bb48c7e2/reward.svg)](https://make.fun/competitions/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

## How it trades

The bot works from hourly bars for FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF. It keeps two sleeves in one target-weight book and rebalances each bar.

The dip sleeve buys a symbol after it closes at least 2.5% below its 21-bar EMA. It sells once the symbol closes 0.75% above that EMA, after 60 bars, or after a 5% fall from the entry close, which also triggers an 8-bar cooldown. Dip names split up to 90% of equity between them.

The rally sleeve holds 42% spread across the whole basket while the equal-weight basket is up more than 0.8% over 18 bars. It switches off when that return turns negative. This gives the bot some exposure in a straight rally, where no dips appear to buy.

One symbol never takes more than 24% of equity, and total exposure stays under 95%. Small target gaps are ignored so fees do not eat the edge. In a quiet window, small starter positions rotate in from bar 48 so the run clears the minimum-trade guardrail.

The bot is deterministic. It reads no clock, no environment and no randomness. `vendor/makefun-bars.ts` is the kit SDK shim, copied as the kit instructs. Everything else is in `main.ts`.

## Dev window numbers

These are dev-window results from the kit's `grade-local`, not a promise about the final window. On the published dev window the bot made +600.67 USDC on 10,000 USDC of capital, with 91 trades, 3.39% max drawdown and 85.29 USDC in fees. The buy-and-hold baseline lost 869.34 USDC on the same window. The final window is collected after the deadline and will look different.
