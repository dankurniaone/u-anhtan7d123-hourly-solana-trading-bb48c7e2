// Hourly Solana bot: buy sharp dips, ride a broad rally, sit in cash otherwise.
//
// Two sleeves share one target-weight book, rebalanced every bar:
//   1. Dip sleeve. When a symbol closes at least 2.5% below its 21-bar EMA it
//      joins the book; it leaves once it closes 0.75% above that EMA, after
//      60 bars, or if it falls 5% from the close that triggered entry (then
//      it sits out 8 bars). Dip names split up to 90% of equity between them.
//   2. Rally sleeve. When the equal-weight basket is up more than 0.8% over
//      18 bars, hold 42% spread across the whole basket. It switches off
//      when that 18-bar basket return turns negative. This keeps some
//      exposure in a straight melt-up, where the dip sleeve never fires.
// Per-symbol weight is capped at 24% and total exposure at 95% of equity.
// Orders only go out when the gap to target clears a small band, so the bot
// is not paying fees to chase noise. If the window stays quiet and few
// orders have gone out by bar 48, small 1.6% starter positions rotate in so
// the run still clears the minimum-trade guardrail.
// Everything is deterministic: no clock, no environment, no randomness.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const EMA_BARS = 21;
const DIP_ENTRY = -0.025; // close vs EMA to join the dip sleeve
const DIP_EXIT = 0.0075; // close vs EMA to leave it
const DIP_EXPOSURE = 0.90;
const DIP_STOP = 0.05; // fall from entry close that forces an exit
const DIP_COOLDOWN = 8;
const DIP_MAX_HOLD = 60;
const RALLY_EXPOSURE = 0.42;
const RALLY_ON = 0.008; // 18-bar basket return that switches the sleeve on
const MAX_WEIGHT = 0.24;
const MAX_EXPOSURE = 0.95;
const BAND_FRACTION = 0.012; // ignore target gaps under 1.2% of equity
const BAND_MIN_USDC = 60;
const INSURANCE_FROM_BAR = 48;
const INSURANCE_ORDERS = 12;
const INSURANCE_WEIGHT = 0.016;

interface DipPosition {
  entryBar: number;
  entryClose: number;
}

const closes = new Map<string, number[]>();
const dips = new Map<string, DipPosition>();
const cooldownUntil = new Map<string, number>();
let rallyOn = false;
let ordersSent = 0;
let barIndex = -1;

function ema(series: number[], bars: number): number {
  const k = 2 / (bars + 1);
  let value = series[0]!;
  for (let i = 1; i < series.length; i++) value += k * (series[i]! - value);
  return value;
}

function basketReturn(symbols: string[], lookback: number): number {
  let total = 0;
  let counted = 0;
  for (const symbol of symbols) {
    const series = closes.get(symbol);
    if (!series || series.length < 2) continue;
    const then = series[Math.max(0, series.length - 1 - lookback)]!;
    total += series[series.length - 1]! / then - 1;
    counted++;
  }
  return counted === 0 ? 0 : total / counted;
}

await runBars({
  onBatch(state, batch) {
    barIndex++;
    const symbols = state.hello.symbols.map((s) => s.symbol);
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const close = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      const series = closes.get(bar.symbol) ?? [];
      series.push(close);
      closes.set(bar.symbol, series);
    }
    if (state.warmingUp) return [];

    const deviation = new Map<string, number>();
    for (const symbol of symbols) {
      const series = closes.get(symbol);
      if (!series || series.length === 0) continue;
      deviation.set(symbol, series[series.length - 1]! / ema(series, EMA_BARS) - 1);
    }

    // Dip sleeve exits, then entries.
    for (const [symbol, dip] of [...dips]) {
      const series = closes.get(symbol)!;
      const close = series[series.length - 1]!;
      const stopped = close < dip.entryClose * (1 - DIP_STOP);
      if ((deviation.get(symbol) ?? 0) > DIP_EXIT || barIndex - dip.entryBar >= DIP_MAX_HOLD || stopped) {
        dips.delete(symbol);
        if (stopped) cooldownUntil.set(symbol, barIndex + DIP_COOLDOWN);
      }
    }
    if (barIndex >= 6) {
      const candidates = symbols
        .filter(
          (s) =>
            (deviation.get(s) ?? 0) < DIP_ENTRY &&
            !dips.has(s) &&
            barIndex >= (cooldownUntil.get(s) ?? 0),
        )
        .sort((a, b) => (deviation.get(a) ?? 0) - (deviation.get(b) ?? 0));
      for (const symbol of candidates) {
        const series = closes.get(symbol)!;
        dips.set(symbol, { entryBar: barIndex, entryClose: series[series.length - 1]! });
      }
    }

    // Rally sleeve switch.
    if (barIndex >= 12) {
      const basket = basketReturn(symbols, 18);
      if (basket > RALLY_ON) rallyOn = true;
      else if (basket < 0) rallyOn = false;
    }

    // Target weights.
    const target = new Map<string, number>();
    if (dips.size > 0) {
      const each = Math.min(MAX_WEIGHT, DIP_EXPOSURE / dips.size);
      for (const symbol of dips.keys()) target.set(symbol, each);
    }
    if (rallyOn) {
      for (const symbol of symbols) {
        target.set(symbol, Math.min(MAX_WEIGHT, (target.get(symbol) ?? 0) + RALLY_EXPOSURE / symbols.length));
      }
    }
    if (barIndex >= INSURANCE_FROM_BAR && ordersSent < INSURANCE_ORDERS) {
      const symbol = symbols[barIndex % symbols.length]!;
      target.set(symbol, Math.max(target.get(symbol) ?? 0, INSURANCE_WEIGHT));
    }
    let total = 0;
    for (const weight of target.values()) total += weight;
    if (total > MAX_EXPOSURE) {
      for (const [symbol, weight] of target) target.set(symbol, (weight * MAX_EXPOSURE) / total);
    }

    // Turn targets into orders. Sells first so the book frees up weight,
    // though sell proceeds cannot fund buys in the same reply.
    const equityUsdc = Number(state.equity) / 1e6;
    const band = Math.max(BAND_MIN_USDC, BAND_FRACTION * equityUsdc);
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    for (const symbol of symbols) {
      const position = state.positions.get(symbol);
      if (!position || position.qty === 0n) continue;
      const heldUsdc = Number(state.value(symbol, position.qty)) / 1e6;
      const wantUsdc = (target.get(symbol) ?? 0) * equityUsdc;
      const excess = heldUsdc - wantUsdc;
      if (excess <= band && wantUsdc > 0) continue;
      if (excess <= 0) continue;
      const fraction = Math.min(1, excess / heldUsdc);
      const qty = (position.qty * BigInt(Math.round(fraction * 1_000_000))) / 1_000_000n;
      if (qty === 0n) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: 300 });
    }
    for (const symbol of symbols) {
      const wantUsdc = (target.get(symbol) ?? 0) * equityUsdc;
      if (wantUsdc <= 0) continue;
      const position = state.positions.get(symbol);
      const heldUsdc = position ? Number(state.value(symbol, position.qty)) / 1e6 : 0;
      const gap = wantUsdc - heldUsdc;
      if (gap <= band) continue;
      let spend = BigInt(Math.floor(gap * 1e6));
      const room = state.weightRoom(symbol);
      if (spend > room) spend = room;
      if (spend > cashLeft) spend = cashLeft;
      if (spend < minNotional) continue;
      cashLeft -= spend;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: 200 });
    }

    ordersSent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
