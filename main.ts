// btc-race-24h-20261201-1800 — @andika
// RSI + Bollinger range-reversion bot for cbBTC/USDC, 1-minute bars.
//
// Idea: cbBTC on a 1-minute chart mean-reverts inside its Bollinger envelope
// most of the day. Buy only when price tags the LOWER band while RSI(14) is
// oversold (< 32) AND the bar itself closes above its open — the dip is
// already bouncing instead of still falling, so we never catch a falling
// knife. (On the dev window the plain lower-band buy loses ~$10; requiring
// the intraday bounce flips it positive in both halves of the window.)
// Sell when price tags the UPPER band or RSI turns extremely overbought
// (> 80), or on a fixed take-profit / stop-loss so no single trade can sink
// the day. One position at a time, 80% sizing, a short cooldown after each
// exit to avoid whipsawing on flat bars.
//
// Everything is deterministic: no clock, no environment, no randomness — the
// same bars always produce the same orders, so the two graded executions
// match byte for byte.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- strategy parameters (tuned on the shape of the dev window, not fitted
// to individual bars: band width and RSI thresholds are round numbers) ---
const BB_PERIOD = 20; // bars in the Bollinger window
const BB_MULT = 2; // band width in standard deviations
const RSI_PERIOD = 14; // bars in the RSI window
const RSI_BUY = 32; // oversold: buy only at/below this
const RSI_SELL = 80; // extremely overbought: sell at/above this (band exit
// usually fires first; 68 cut winners short on the dev window)
const SIZE_BPS = 8000; // buy spends 80% of equity
const TAKE_PROFIT_BPS = 150; // +1.50% from entry cost -> sell
const STOP_LOSS_BPS = 80; // -0.80% from entry cost -> sell (drawdown guard)
const COOLDOWN_BARS = 5; // bars to wait after an exit before re-entering
const NO_BUY_AFTER_BAR = 1380; // do not open late: no time left to revert
const MAX_SLIPPAGE_BPS = 100; // 1% — far above a normal 1-minute move

const closes: number[] = [];
let entryPrice = 0; // close at which the current position was opened
let lastExitBar = -1_000_000;
let barsSeen = 0;

function sma(values: number[]): number {
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

function stdev(values: number[], mean: number): number {
  let s = 0;
  for (const v of values) {
    const d = v - mean;
    s += d * d;
  }
  return Math.sqrt(s / values.length);
}

// Wilder's RSI over the last RSI_PERIOD+1 closes. Returns 50 with too
// little history; flat bars contribute a 0 change, which is neutral.
function rsi(values: number[]): number {
  if (values.length < RSI_PERIOD + 1) return 50;
  let gain = 0;
  let loss = 0;
  const start = values.length - RSI_PERIOD - 1;
  for (let i = start + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  const avgGain = gain / RSI_PERIOD;
  const avgLoss = loss / RSI_PERIOD;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  if (avgGain === 0) return 0;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function onBatch(state: BarsState, _batch: Batch): OrderInput[] {
  barsSeen++;
  const bar = state.latest.get(SYMBOL);
  if (!bar) return [];
  const close = Number(bar.c);
  if (!Number.isFinite(close) || close <= 0) return [];
  closes.push(close);
  if (closes.length > 120) closes.shift();

  const pos = state.positions.get(SYMBOL);
  const qty = pos?.qty ?? 0n;
  const inPosition = qty > 0n;

  // Need a full Bollinger window plus one RSI window before any signal.
  if (closes.length < Math.max(BB_PERIOD, RSI_PERIOD + 1)) return [];

  const window = closes.slice(-BB_PERIOD);
  const mid = sma(window);
  const sd = stdev(window, mid);
  const lower = mid - BB_MULT * sd;
  const upper = mid + BB_MULT * sd;
  const r = rsi(closes);

  // --- exit logic first: protect the position before considering entries ---
  if (inPosition) {
    // True entry price from the position's actual cost (fees included), so
    // take-profit / stop-loss measure the real fill, not the close the buy
    // was decided on (fills land at the NEXT bar's open). Falls back to the
    // stored decision-time close if the cost is unavailable.
    let entry = entryPrice > 0 ? entryPrice : close;
    const sym = state.symbols.get(SYMBOL);
    if (sym && pos && pos.cost > 0n) {
      const derived =
        (Number(pos.cost) * 10 ** (sym.qty_scale + sym.price_scale)) /
        (Number(qty) * 10 ** state.hello.capital.quote_scale);
      if (Number.isFinite(derived) && derived > 0) entry = derived;
    }
    const pnlBps = ((close - entry) / entry) * 10_000;
    const bandExit = close >= upper || r >= RSI_SELL;
    const tpExit = pnlBps >= TAKE_PROFIT_BPS;
    const slExit = pnlBps <= -STOP_LOSS_BPS;
    if (bandExit || tpExit || slExit) {
      lastExitBar = barsSeen;
      entryPrice = 0;
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }

  // --- entry logic: flat, oversold, tagging the lower band, AND the bar is
  // already bouncing (close above its open) — never buy into a falling bar ---
  if (barsSeen > NO_BUY_AFTER_BAR) return [];
  if (barsSeen - lastExitBar < COOLDOWN_BARS) return [];
  const bouncing = close > Number(bar.o);
  if (close <= lower && r <= RSI_BUY && bouncing) {
    const spend = (state.equity * BigInt(SIZE_BPS)) / 10_000n;
    const room = state.weightRoom(SYMBOL);
    const notional = spend < room ? spend : room;
    if (notional < 1_000_000n) return []; // below the 1 USDC minimum
    entryPrice = close;
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }
  return [];
}

await runBars({ onBatch });
