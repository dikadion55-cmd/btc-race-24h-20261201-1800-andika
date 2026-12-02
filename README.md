# BTC Race Bot — @andika (RSI + Bollinger Range Reversion)

make.fun entry for **btc-race-24h-20261201-1800**: a bot that trades
Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars,
starting from $1,000 paper money.

## Strategy

Range reversion with two confirmations plus a bounce filter:

- **Buy** only when price tags the **lower Bollinger band (20, 2σ)** while
  **RSI(14) < 32** (oversold) **and** the bar closes above its open — the dip
  is already bouncing, never a falling knife.
- **Sell** when price tags the **upper band** or **RSI > 80**, or on a
  take-profit (+1.5%) / stop-loss (−0.8%) from the real fill cost.
- One position at a time, 80% of equity per entry, 5-bar cooldown after
  each exit, no new entries in the last 60 bars.

## Dev-window grade (local, process driver)

- **Net PnL: +4.913 USDC** (dev gate: > 0 ✓)
- 10 trades (5 round trips), win rate 100%, max drawdown 0.52%
- Guardrails met (≥1 trade, drawdown ≤ 25%)

## Run

Node 22, standard library only. Entry point: `main.ts` (vendored
protocol shim under `vendor/`).
