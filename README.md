![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)

# Pump.fun Replay Sprint — Paper Bot

A momentum-scalping bot for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/competitions/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) bounty on make.fun. It trades 10 SOL of paper money on a 24h replay of pump.fun bonding-curve events.

## Strategy

Most pump.fun coins die within minutes, but the ones that run, run fast. The bot only buys coins that prove sustained early demand:

- **Fresh-launch filter:** coin is 100–200 slots old, price ≥ 2.0x its creation price, still within 5% of its peak since creation, with ≥ 10 trades from ≥ 8 distinct wallets and buy SOL clearly dominating sell SOL.
- **Size:** 0.15 SOL per entry (clamped by the 1% of real-reserve size cap), max 5 open positions.
- **Exits:** sell everything at +30% (take-profit), hard stop at −8%, stale exit after 600 slots without progress. Sells are sized so their quote-out never exceeds 85% of the curve's real SOL reserves (a sell the curve cannot pay is refused outright), and use wide slippage so exits always fill instead of stranding the position in a dump.

Everything is deterministic: every decision comes from the batch state (slots, reserves, fills). No clock, no randomness, no environment reads.

## Layout

- `main.ts` — entrypoint (`node /bot/main.ts` under the grader)
- `strategy.ts` — the strategy (parameters in `DEFAULT_PARAMS`)
- `vendor/makefun-bot.ts` — the kit's SDK shim, byte-identical

## Dev backtest (kit dataset, local sim)

- Net PnL: **+0.087 SOL** (fills 132, 66 distinct mints, 66 round trips, 21 wins, max drawdown 0.039)
- Nearby thresholds score +0.06…+0.26, so the result is a broad plateau rather than a tuned peak — but it leans on its 3 best coins (+0.36 SOL of the +0.09 net; ex-top-3 is −0.28), and it is below the dev top-10% cutoff (0.90 SOL). Honest read: a small positive edge on dev, not a top-10% entry.
