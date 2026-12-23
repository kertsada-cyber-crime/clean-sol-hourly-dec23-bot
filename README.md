# clean-sol-hourly-dec23-bot

[![make.fun · u-luna-dev-clean-hourly-solana-06360413](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/kertsada-cyber-crime/clean-sol-hourly-dec23-bot/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/kertsada-cyber-crime/clean-sol-hourly-dec23-bot/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)

Deterministic hourly SOL/USDC paper-trading bot for make.fun's
[Clean Hourly Solana Paper Bot Benchmark (Dec 23)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413)
(`u-luna-dev-clean-hourly-solana-06360413`, harness `bars-replay/v1`).

## Strategy — "CleanDip"

Long-only, no leverage, no shorts. Two signal legs on 1h bars of FARTCOIN,
JITOSOL, POPCAT, RAY, SOL, WETH and WIF:

1. **Dip (main):** buy when Wilder RSI(7) < 22 (deep oversold). Exit on
   take-profit +4% over cost, stop-loss −5%, RSI(7) ≥ 65, or 24 bars held.
2. **Breakout (regime insurance, max 2 concurrent):** washout ≥ 8% below the
   24-bar high within the last 12 bars, RSI(7) < 45, close above a rising
   EMA(6). Exit on close < EMA(6), stop −2.5%, take-profit +4%, or 24 bars.

Sizing: `min(25% equity, cash / candidates)`, max 6 open positions, dip
candidates first. Sells are placed before buys in each reply, so sell
proceeds never fund a buy in the same reply.

Fully deterministic: float64 math only, no clock, no environment, no
randomness — two runs produce byte-identical action logs.

## Layout

- `main.ts` — the entrypoint (Node 22, TypeScript run as-is).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK, vendored verbatim.

## Local grade

From the unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/clean-sol-hourly-dec23-bot --driver process
```

## License

MIT — see [LICENSE](LICENSE).
