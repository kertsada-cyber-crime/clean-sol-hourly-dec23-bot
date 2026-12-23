// CleanDip — deterministic hourly SOL/USDC paper-trading bot.
// Strategy (original, written from scratch for this bounty):
//   Dip leg (main): buy when Wilder RSI(7) < 22 (deep oversold).
//     Exit: take-profit +4% over cost, stop-loss -5%, RSI(7) >= 65, or 24 bars held.
//   Breakout leg (regime insurance, max 2 concurrent): washout >= 8% below the
//     24-bar high within the last 12 bars, RSI(7) < 45, and the close above a
//     rising EMA(6). Exit: close < EMA(6), stop -2.5%, take-profit +4%, or 24 bars.
//   Sizing: min(25% equity, cash / candidates), max 6 open positions, dip first.
//   Long-only, no leverage, no shorts. Fully deterministic: float64 math only,
//   no clock, no environment, no randomness. Sells are placed before buys so
//   sell proceeds never fund a buy in the same reply (harness rule).
//
// Runs on agent-fun/bars-replay/v1 via the kit SDK (vendor/makefun-bars.ts).

import { BPS, runBars, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 100;

// --- dip leg ---
const DIP_RSI_PERIOD = 7;
const DIP_RSI_ENTER = 20;
const DIP_RSI_EXIT = 65;
const DIP_TAKE_PROFIT_BPS = 400; // +4% over cost
const DIP_STOP_LOSS_BPS = 500; // -5% under cost
const DIP_MAX_HOLD_BARS = 24;

// --- breakout leg ---
const BRK_EMA_PERIOD = 6;
const BRK_LOOKBACK_BARS = 24;
const BRK_WASHOUT_WINDOW = 12;
const BRK_WASHOUT_BPS = 800; // >= 8% below the 24-bar high
const BRK_RSI_MAX = 45;
const BRK_MAX_POSITIONS = 2;
const BRK_TAKE_PROFIT_BPS = 400;
const BRK_STOP_LOSS_BPS = 250; // -2.5% under cost
const BRK_MAX_HOLD_BARS = 24;

const MAX_POSITIONS = 6;

interface Held {
  symbol: string;
  leg: 'dip' | 'brk';
  entryBar: number; // seq of the batch on which the buy was decided
}

// Per-symbol price history (closes, oldest first), built from every batch.
const closes = new Map<string, number[]>();
const held = new Map<string, Held>();

function priceOf(closeRaw: bigint, priceScale: number): number {
  return Number(closeRaw) / 10 ** priceScale;
}

/** Wilder RSI over the last `period` closes; null until period + 1 closes exist. */
function rsi(history: number[], period: number): number | null {
  if (history.length < period + 1) return null;
  // Wilder RSI: seed averages over the first `period` deltas, then smooth forward.
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < history.length; i++) {
    const d = history[i]! - history[i - 1]!;
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    if (i <= period) {
      avgGain += g / period;
      avgLoss += l / period;
    } else {
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
    }
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/** EMA over the full history; null until `period` closes exist. */
function ema(history: number[], period: number): number | null {
  if (history.length < period) return null;
  const k = 2 / (period + 1);
  let e = 0;
  for (let i = 0; i < period; i++) e += history[i]!;
  e /= period;
  for (let i = period; i < history.length; i++) e = history[i]! * k + e * (1 - k);
  return e;
}

/** Highest close of the last `n` bars (including the latest). */
function highOf(history: number[], n: number): number {
  let h = -Infinity;
  for (let i = Math.max(0, history.length - n); i < history.length; i++) {
    if (history[i]! > h) h = history[i]!;
  }
  return h;
}

/** Lowest close of the last `n` bars (including the latest). */
function lowOf(history: number[], n: number): number {
  let l = Infinity;
  for (let i = Math.max(0, history.length - n); i < history.length; i++) {
    if (history[i]! < l) l = history[i]!;
  }
  return l;
}

await runBars({
  onBatch(state) {
    if (state.warmingUp) return [];
    const symbols = state.hello.symbols.map((s) => s.symbol);

    // Fold this batch's closes into history.
    for (const sym of symbols) {
      const bar = state.latest.get(sym);
      if (!bar) continue;
      const meta = state.symbols.get(sym)!;
      const hist = closes.get(sym) ?? [];
      hist.push(priceOf(BigInt(bar.c), meta.price_scale));
      closes.set(sym, hist);
    }

    const orders: OrderInput[] = [];
    const seq = state.seq;

    // ---- exits first (sells never fund buys in the same reply) ----
    for (const [sym, h] of [...held.entries()]) {
      const pos = state.positions.get(sym);
      const hist = closes.get(sym) ?? [];
      const close = state.close(sym);
      if (!pos || close === null || hist.length === 0) {
        if (!pos) held.delete(sym);
        continue;
      }
      const meta = state.symbols.get(sym)!;
      const price = priceOf(close, meta.price_scale);
      const value = state.value(sym, pos.qty, close);
      const cost = pos.cost;
      // PnL in bps vs cost, integer math on bigints.
      const pnlBps = ((value - cost) * 10_000n) / cost;
      const r = rsi(hist, DIP_RSI_PERIOD);
      const e = ema(hist, BRK_EMA_PERIOD);
      const heldBars = seq - h.entryBar;
      let exit = false;
      if (h.leg === 'dip') {
        if (pnlBps >= BigInt(DIP_TAKE_PROFIT_BPS)) exit = true;
        else if (pnlBps <= -BigInt(DIP_STOP_LOSS_BPS)) exit = true;
        else if (r !== null && r >= DIP_RSI_EXIT) exit = true;
        else if (heldBars >= DIP_MAX_HOLD_BARS) exit = true;
      } else {
        if (pnlBps >= BigInt(BRK_TAKE_PROFIT_BPS)) exit = true;
        else if (pnlBps <= -BigInt(BRK_STOP_LOSS_BPS)) exit = true;
        else if (e !== null && price < e) exit = true;
        else if (heldBars >= BRK_MAX_HOLD_BARS) exit = true;
      }
      if (exit) {
        // Keep the held record until the position is actually gone (next
        // batch): a rejected sell is retried next bar instead of orphaning it.
        orders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput);
      }
    }

    // ---- entries ----
    const openCount = state.positions.size;
    const room = MAX_POSITIONS - openCount;
    if (room <= 0) return orders;

    const dipCandidates: string[] = [];
    const brkCandidates: string[] = [];
    const brkOpen = [...held.values()].filter((h) => h.leg === 'brk').length;

    for (const sym of symbols) {
      if (state.positions.has(sym) || held.has(sym)) continue;
      const hist = closes.get(sym) ?? [];
      if (hist.length < DIP_RSI_PERIOD + 1) continue;
      const r = rsi(hist, DIP_RSI_PERIOD);
      if (r === null) continue;
      const price = hist[hist.length - 1]!;
      if (r < DIP_RSI_ENTER) {
        dipCandidates.push(sym);
        continue;
      }
      // Breakout leg: washout then reclaim.
      if (brkOpen + brkCandidates.length >= BRK_MAX_POSITIONS) continue;
      if (r >= BRK_RSI_MAX) continue;
      if (hist.length < BRK_LOOKBACK_BARS) continue;
      const hi24 = highOf(hist, BRK_LOOKBACK_BARS);
      const lo12 = lowOf(hist, BRK_WASHOUT_WINDOW);
      const washoutBps = ((hi24 - lo12) / hi24) * 10_000;
      if (washoutBps < BRK_WASHOUT_BPS) continue;
      const e = ema(hist, BRK_EMA_PERIOD);
      const ePrev = ema(hist.slice(0, -1), BRK_EMA_PERIOD);
      if (e === null || ePrev === null) continue;
      if (price > e && e > ePrev) brkCandidates.push(sym);
    }

    // Dip first, then breakout; universe order (deterministic) inside each leg.
    const candidates: { symbol: string; leg: 'dip' | 'brk' }[] = [
      ...dipCandidates.map((symbol) => ({ symbol, leg: 'dip' as const })),
      ...brkCandidates.map((symbol) => ({ symbol, leg: 'brk' as const })),
    ].slice(0, room);
    if (candidates.length === 0) return orders;

    const slice = state.cash / BigInt(candidates.length);
    const byWeight = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
    const size = slice < byWeight ? slice : byWeight;
    if (size < BigInt(state.hello.fees.min_notional_quote_units)) return orders;

    for (const c of candidates) {
      orders.push({ side: 'buy', symbol: c.symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
      held.set(c.symbol, { symbol: c.symbol, leg: c.leg, entryBar: seq });
    }
    return orders;
  },
});

