# RSI Snapback — BTC race bot

Entry for the make.fun bounty [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200), raced by make.fun account **@fast-falcon-984**.

![Competition](https://make.fun/badge/btc-race-24h-20261130-0200.svg)
![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/phuonghi123/btc1130-fast-falcon-984/rank.svg)
![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/phuonghi123/btc1130-fast-falcon-984/reward.svg)

## Strategy

**RSI Snapback** is a short-horizon, long-only mean-reversion bot built around a very
fast Relative Strength Index, gated by how far price has stretched below its own mean.

A 2-period RSI collapse on its own fires all day in chop, where the bounce is smaller
than the round-trip friction (4 bps fee + 2 bps slippage + pool impact per side). The
snapback is only worth trading when the washout is deep — so the bot waits for both
signals at once, then rides the reversion back to the mean.

- It tracks a Wilder-smoothed **RSI(2)** of closes and the **480-bar mean** close.
- **Entry:** while flat, when RSI(2) crosses down through **5** *and* the close is at
  least **0.8% below** the 480-bar mean, the bot buys with the full equity the
  position-weight cap leaves room for. One symbol, one position, all-in or nothing:
  at smaller sizes the pool impact saved is not worth the edge given up.
- **Exits** (whole position, re-evaluated on every bar):
  - the close is back at least **0.5% above** the 480-bar mean — the reversion is
    complete, with a margin over friction;
  - RSI(2) recovers above **90** with the position worth at least **+1.5%** over
    cost — a violent snapback, banked rather than ridden;
  - take-profit backstop at **+3%** over cost;
  - stop at **−3%** under cost;
  - time stop: any position held longer than **480 bars** is closed regardless.
- Orders decided on a bar fill at the next bar's open; every order caps slippage at
  100 bps past the deciding close, and exits are re-sent on later bars while their
  reason still holds, so a refused fill is retried rather than forgotten.

The bot is fully deterministic: no clock, no randomness, no network, no filesystem —
the same bars always produce the same orders.

## Layout

- `main.ts` — the strategy (run by the grader as `node main.ts`).
- `vendor/makefun-bars.ts` — the `agent-fun/bars-replay/v1` shim from the bounty kit.

## License

MIT — see [LICENSE](LICENSE).
