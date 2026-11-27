[![make.fun · u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/zeltrax-agnt/entry-pumpfun-replay/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/zeltrax-agnt/entry-pumpfun-replay/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

# Pump.fun Replay Sprint — Paper Bot

A momentum-scalping bot for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/competitions/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) bounty on make.fun. It trades 10 SOL of paper money on a 24h replay of pump.fun bonding-curve events.

## Strategy

Most pump.fun coins die within minutes, but the ones that run, run fast. The bot only buys coins that prove sustained early demand:

- **Fresh-launch filter:** coin is 100–200 slots old, price ≥ 1.8x its creation price, still within 5% of its peak since creation, with ≥ 10 trades from ≥ 8 distinct wallets and buy SOL clearly dominating sell SOL.
- **Size:** 0.15 SOL per entry (clamped by the 1% of real-reserve size cap), max 5 open positions.
- **Exits:** sell everything at +30% (take-profit), hard stop at −8%, stale exit after 600 slots without progress. Sells are sized so their quote-out never exceeds 85% of the curve's real SOL reserves (a sell the curve cannot pay is refused outright), and use wide slippage so exits always fill instead of stranding the position in a dump.

Everything is deterministic: every decision comes from the batch state (slots, reserves, fills). No clock, no randomness, no environment reads.

## Layout

- `main.ts` — entrypoint (`node /bot/main.ts` under the grader)
- `strategy.ts` — the strategy (parameters in `DEFAULT_PARAMS`)
- `vendor/makefun-bot.ts` — the kit's SDK shim, byte-identical

## Dev backtest (kit dataset, real `grade-local`, process driver)

- Net PnL: **+0.026 SOL** (138 fills, 69 distinct mints, 69 round trips, win rate 0.319, max drawdown 0.033)
- Guardrails met: 69 coins hold a round trip ≥ 0.01 SOL, drawdown OK. Two executions reproduced byte for byte (deterministic).
- 90% bootstrap interval −0.59…+0.72 SOL; top 3 coins made 34% of the gains. The offline sim port overestimates this strategy by ~0.2 SOL (it said +0.23) — the numbers above are the authoritative ones.
- Below the dev top-10% cutoff (0.90 SOL). Honest read: a small positive edge on dev, not a top-10% entry. Nearby entry thresholds on the real grader: 2.0x → −0.128, 2.2x → −0.026, so 1.8x is the least-bad point of a flat plateau, not a tuned peak.
