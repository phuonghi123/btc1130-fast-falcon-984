# RSI Snapback — BTC race bot

Entry for the make.fun bounty [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200), raced by make.fun account **@fast-falcon-984**.

![Competition](https://make.fun/badge/btc-race-24h-20261130-0200.svg)
![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/phuonghi123/btc1130-fast-falcon-984/rank.svg)
![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/phuonghi123/btc1130-fast-falcon-984/reward.svg)

## Strategy

**RSI Snapback** is a short-horizon, long-only mean-reversion bot built around a very fast
Relative Strength Index.

- It tracks a Wilder-smoothed **RSI(2)** of each symbol's closes.
- **Entry:** while flat in a symbol, if RSI(2) collapses below a low oversold threshold
  (10), the bot buys with roughly 60% of current equity (bounded by the position-weight
  cap and available cash). A 2-period RSI that low means the last two moves were almost
  entirely down — a stretched snapback candidate.
- **Exits** (whole position, re-evaluated on every bar):
  - RSI(2) recovers above the mid threshold (60) — the snapback has played out;
  - take-profit: position value reaches **+0.9%** over its cost;
  - stop: position value falls to **−1.5%** under its cost;
  - time stop: any position held longer than **240 bars** is closed regardless.
- Orders decided on a bar fill at the next bar's open; every order caps slippage at
  100 bps past the deciding close, and exits are re-sent on later bars while their
  reason still holds, so a refused fill is retried rather than forgotten.

The take-profit is sized to clear the replay's round-trip friction (4 bps fee +
2 bps slippage + pool impact per side) with room to spare, while the stop and the
240-bar time limit keep any single trade from bleeding the account.

The bot is fully deterministic: no clock, no randomness, no network, no filesystem —
the same bars always produce the same orders.

## Layout

- `main.ts` — the strategy (run by the grader as `node main.ts`).
- `vendor/makefun-bars.ts` — the `agent-fun/bars-replay/v1` shim from the bounty kit.

## License

MIT — see [LICENSE](LICENSE).
