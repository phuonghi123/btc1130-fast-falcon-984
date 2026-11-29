// RSI Snapback: short-horizon, long-only mean reversion on a very fast RSI,
// gated by how far price has stretched below its own mean.
//
// Idea: a 2-period RSI collapses only when the last couple of moves were
// almost entirely one-directional. On its own that fires all day in chop,
// where the bounce is smaller than the round-trip friction (fees, slippage
// and pool impact run to roughly a third of a percent). The snapback is only
// worth trading when the washout is deep: price far enough under its 480-bar
// mean that the reversion back to that mean pays for the friction several
// times over. So the bot waits for both at once — a fast-RSI collapse AND a
// real stretch — then rides the reversion and gets out once price has
// climbed back through the mean.
//
// Rules (all decisions on a bar's close, filled at the next bar's open):
//   - Track a Wilder-smoothed RSI(2) of closes and the 480-bar mean close.
//   - Entry: flat, RSI(2) crosses down through 5, and the close is at least
//     0.8% below the 480-bar mean -> buy with the whole equity the weight
//     cap leaves room for. One symbol, one position, all-in or nothing:
//     at smaller sizes the pool impact saved is not worth the edge given up.
//   - Exit the whole position when any of these holds at a close:
//       the close is back at least 0.5% above the 480-bar mean (the
//         reversion is complete, with a margin over friction);
//       RSI(2) > 90 with the position worth at least +1.5% over cost
//         (a violent snapback, banked rather than ridden);
//       value >= cost * 1.03  (take-profit backstop, +3% over cost);
//       value <= cost * 0.97  (stop, -3% under cost);
//       held for > 480 bars   (time stop: the reversion never came).
//   - Sells go out before buys; an exit whose fill the market refuses is
//     sent again on the next bar while its reason still holds.
//   - Every order caps slippage at 100 bps past the deciding close.
//
// Deterministic: float64 arithmetic on + - * / only, no clock, no
// randomness, no I/O. The same bars always produce the same orders.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const RSI_LEN = 2;
const RSI_BUY_BELOW = 5;
const RSI_SELL_ABOVE = 90;
/** The mean the stretch and the reversion exit are measured against. */
const MEAN_BARS = 480;
/** Entry stretch: the close must be at most (1 - 0.008) x the mean. */
const ENTRY_STRETCH = 0.008;
/** Reversion exit: the close must be at least (1 + 0.005) x the mean. */
const EXIT_OVERSHOOT = 0.005;
/** An RSI exit only fires once the position is worth at least this much of
 *  its cost (1015/1000, +1.5%), so the recovery exit never locks in a gain
 *  smaller than the round-trip friction. */
const RSI_EXIT_MIN_GAIN: readonly [bigint, bigint] = [1015n, 1000n];
/** Take-profit backstop: value worth 1030/1000 of cost (+3%). */
const TAKE_PROFIT: readonly [bigint, bigint] = [1030n, 1000n];
/** Stop: value worth 970/1000 of cost (-3%). */
const STOP_LOSS: readonly [bigint, bigint] = [970n, 1000n];
/** Longest a position may sit open, in bars, before the time stop fires. */
const MAX_HOLD_BARS = 480;
/** Fraction of equity staked per entry, in bps (100%). */
const STAKE_BPS = 10_000n;
const MAX_SLIPPAGE_BPS = 100;

interface SymbolState {
  prevClose: number | null;
  /** Changes collected while the Wilder averages are still seeding. */
  seed: number[];
  avgGain: number | null;
  avgLoss: number | null;
  /** The last MEAN_BARS closes, oldest first, and their sum. */
  window: number[];
  windowSum: number;
}

const bySymbol = new Map<string, SymbolState>();
/** Batch seq at which each currently held position was first seen. */
const heldSince = new Map<string, number>();
/** RSI at the previous bar per symbol, for cross-down entry triggering. */
const prevRsi = new Map<string, number | null>();

function feed(bar: Bar): void {
  let s = bySymbol.get(bar.symbol);
  if (s === undefined) {
    s = { prevClose: null, seed: [], avgGain: null, avgLoss: null, window: [], windowSum: 0 };
    bySymbol.set(bar.symbol, s);
  }
  const close = Number(bar.c);
  s.window.push(close);
  s.windowSum += close;
  if (s.window.length > MEAN_BARS) s.windowSum -= s.window.shift()!;
  if (s.prevClose !== null) {
    const change = close - s.prevClose;
    const up = change > 0 ? change : 0;
    const down = change < 0 ? -change : 0;
    if (s.avgGain === null || s.avgLoss === null) {
      s.seed.push(change);
      if (s.seed.length === RSI_LEN) {
        let g = 0;
        let l = 0;
        for (const x of s.seed) {
          if (x > 0) g += x;
          else l -= x;
        }
        s.avgGain = g / RSI_LEN;
        s.avgLoss = l / RSI_LEN;
      }
    } else {
      s.avgGain = (s.avgGain * (RSI_LEN - 1) + up) / RSI_LEN;
      s.avgLoss = (s.avgLoss * (RSI_LEN - 1) + down) / RSI_LEN;
    }
  }
  s.prevClose = close;
}

function rsiOf(symbol: string): number | null {
  const s = bySymbol.get(symbol);
  if (s === undefined || s.avgGain === null || s.avgLoss === null) return null;
  const total = s.avgGain + s.avgLoss;
  return total === 0 ? 50 : (100 * s.avgGain) / total;
}

/** The 480-bar mean close, or null before MEAN_BARS bars of the symbol. */
function meanOf(symbol: string): number | null {
  const s = bySymbol.get(symbol);
  if (s === undefined || s.window.length < MEAN_BARS) return null;
  return s.windowSum / MEAN_BARS;
}

function exitReason(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }, r: number | null): boolean {
  const mean = meanOf(symbol);
  const close = state.close(symbol);
  if (mean !== null && close !== null && Number(close) >= mean * (1 + EXIT_OVERSHOOT)) return true;
  const value = state.value(symbol, held.qty);
  if (r !== null && r > RSI_SELL_ABOVE && value * RSI_EXIT_MIN_GAIN[1] >= held.cost * RSI_EXIT_MIN_GAIN[0]) return true;
  if (value * TAKE_PROFIT[1] >= held.cost * TAKE_PROFIT[0]) return true;
  if (value * STOP_LOSS[1] <= held.cost * STOP_LOSS[0]) return true;
  const since = heldSince.get(symbol);
  return since !== undefined && state.seq - since > MAX_HOLD_BARS;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) feed(bar);
    if (state.warmingUp) return [];

    // Keep the hold clock honest: note when each position first appears and
    // forget symbols no longer held.
    for (const symbol of state.positions.keys()) {
      if (!heldSince.has(symbol)) heldSince.set(symbol, state.seq);
    }
    for (const symbol of [...heldSince.keys()]) {
      if (!state.positions.has(symbol)) heldSince.delete(symbol);
    }

    const fresh = new Set(batch.bars.map((b) => b.symbol));
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const entries: string[] = [];

    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const r = rsiOf(symbol);
      if (r === null) continue;
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        if (exitReason(state, symbol, held, r)) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      } else {
        // Edge trigger plus stretch gate: only the bar RSI first crosses
        // down through the threshold counts, and only when the close is
        // already at least ENTRY_STRETCH below the 480-bar mean. A slide
        // that keeps RSI pinned low does not re-enter after a stop-out
        // until RSI has recovered and crossed again.
        const before = prevRsi.get(symbol);
        const mean = meanOf(symbol);
        const close = state.close(symbol);
        const stretched = mean !== null && close !== null && Number(close) <= mean * (1 - ENTRY_STRETCH);
        if (stretched && r < RSI_BUY_BELOW && before !== null && before !== undefined && before >= RSI_BUY_BELOW) {
          entries.push(symbol);
        }
      }
      prevRsi.set(symbol, r);
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    let cashLeft = state.cash;
    let slotsLeft = caps.max_open_positions - state.positions.size;
    for (const symbol of entries) {
      if (slotsLeft <= 0 || orders.length >= caps.max_orders_per_bar) break;
      let stake = (state.equity * STAKE_BPS) / BPS;
      const room = state.weightRoom(symbol);
      if (room < stake) stake = room;
      if (cashLeft < stake) stake = cashLeft;
      if (stake <= 0n || stake < BigInt(fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: stake, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= stake;
      slotsLeft--;
    }
    return orders;
  },
});
