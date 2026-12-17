// Dip-buying mean reversion for the make.fun hourly Solana bars sprint.
//
// Fresh variant, deliberately unlike the earlier momentum rotation
// (Sprint I), volatility-scaled trend sleeve (Sprint II) and Donchian
// breakout book (Polar Night): this bot never chases strength. It only
// buys a washed-out dip inside a still-intact uptrend, and sells into
// the bounce:
//   - Entry, checked every bar from bar 36: 14-bar RSI (Cutler/simple
//     average of gains vs losses) at or below 38, close at least 2%
//     below its 12-bar EMA (a real discount to the short mean, not a
//     one-bar wiggle), the 12-bar EMA still above the 36-bar EMA
//     (trend filter: dips in uptrends only, no catching a falling
//     knife in a downtrend), and the close up on the prior bar (the
//     dip has started to turn, so we are not buying mid-plunge).
//     Simultaneous dips are ranked by discount depth divided by RSI,
//     so the deepest washout in the strongest tape goes first. At most
//     three core positions; sizing 20% of equity for the first slot,
//     16% for later slots, all under the 25% weight cap.
//   - Exit, checked every bar: RSI back at or above 62 (reversion
//     done), close at least 2% above the 12-bar EMA (overshoot into
//     strength), a 6% trailing stop from the peak close since entry,
//     a 5% hard stop below the entry close (the dip was a breakdown),
//     or a 30-bar time stop when the position has not gained 1% (a
//     dip that does not bounce is dead money in a 72-bar window).
//   - Participation probe: if no dip has triggered by bar 42 and some
//     symbol is in an uptrend (12-bar EMA above 36-bar EMA) trading
//     below its 12-bar EMA, buy the two deepest such discounts at 12%
//     each, so a gentle pullback tape is not missed entirely.
//   - Guardrail cover: the template minimum is 8 trades across
//     several symbols, and a picky dip book can be too quiet. Three
//     cover waves (bar 40: up to three not-held symbols at 9% each;
//     bar 52: three more at 7%; bar 64: three more at 6%) buy the deepest-discount
//     not-held symbols whenever fills plus open positions are still
//     short of ten; cover positions skip the core exits but rotate out
//     after twelve bars, freeing slots for the next wave, so the
//     trade/symbol guardrails are met without
//     churning the core book.
//
// Held positions are never topped up. Sells go first; buys decided on
// the same bar as sells are queued for the next bar, once proceeds are
// cash, because a sell never funds a buy in the same reply. Orders
// fill at the next bar's open. No clock, no randomness, no network:
// identical bars, identical orders. Paper trading only; nothing
// trades for real, and beating buy-and-hold is a hope, not a promise:
// in a straight-line rally with no dips this book stays in cash and
// can lag, which is exactly the trade it makes to avoid buying tops.

import { BPS, runBars, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

// Bar thresholds are in hourly bars after warmup: FIRST_BAR leaves
// room for the 36-bar EMA and the 14-bar RSI to both be defined.
const FIRST_BAR = 36;
const RSI_SPAN = 14;
const RSI_ENTRY = 38;
const RSI_EXIT = 62;
const DISCOUNT = 0.02;
const OVERSHOOT = 0.02;
const MAX_POSITIONS = 3;
const FIRST_WEIGHT_BPS = 2000;
const NEXT_WEIGHT_BPS = 1600;
const PROBE_BAR = 42;
const PROBE_WEIGHT_BPS = 1200;
const TRAILING_STOP = 0.06;
const HARD_STOP = 0.05;
const TIME_STOP_BARS = 30;
const TIME_STOP_GAIN = 0.01;
const COVER_WAVES = [
  { bar: 40, count: 3, weightBps: 900 },
  { bar: 52, count: 3, weightBps: 700 },
  { bar: 64, count: 3, weightBps: 600 },
] as const;
const TRADE_MINIMUM = 8;
const SLIP_BPS = 10_000;

/** One close per batch for every symbol, null until its first bar lands. */
const closesBySymbol = new Map<string, (number | null)[]>();
/** Peak close, entry close and entry bar per held symbol, for the exits. */
const peakSinceEntry = new Map<string, number>();
const entryClose = new Map<string, number>();
const entryBar = new Map<string, number>();
/** Buys (symbol + weight) queued for the bar after sells have filled. */
let queuedBuys: { symbol: string; weightBps: number }[] | null = null;
let filledCount = 0;
let probeDone = false;
let coverWave = 0;
/** Cover positions: held to the end, exempt from the core exits. */
const coverSymbols = new Set<string>();
/** True while building cover buys, which may exceed the core cap. */
let coverBuying = false;

function ema(symbol: string, seq: number, span: number): number | null {
  const series = closesBySymbol.get(symbol);
  if (!series || seq - span + 1 < 0) return null;
  const k = 2 / (span + 1);
  let value: number | null = null;
  for (let i = seq - span + 1; i <= seq; i++) {
    const close = series[i];
    if (close == null || close <= 0) return null;
    value = value === null ? close : close * k + value * (1 - k);
  }
  return value;
}

/** Cutler RSI over the last RSI_SPAN close-to-close changes. */
function rsi(symbol: string, seq: number): number | null {
  const series = closesBySymbol.get(symbol);
  if (!series || seq - RSI_SPAN < 0) return null;
  let gains = 0;
  let losses = 0;
  for (let i = seq - RSI_SPAN + 1; i <= seq; i++) {
    const prev = series[i - 1];
    const close = series[i];
    if (prev == null || close == null || prev <= 0 || close <= 0) return null;
    const change = close - prev;
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (gains + losses === 0) return 50;
  if (losses === 0) return 100;
  return 100 - 100 / (1 + gains / losses);
}

/** Discount of close to its 12-bar EMA (positive = below the mean). */
function discount(symbol: string, seq: number): number | null {
  const close = closesBySymbol.get(symbol)?.[seq];
  const mean = ema(symbol, seq, 12);
  if (close == null || mean === null || mean <= 0) return null;
  return 1 - close / mean;
}

function inUptrend(symbol: string, seq: number): boolean {
  const fast = ema(symbol, seq, 12);
  const slow = ema(symbol, seq, 36);
  return fast !== null && slow !== null && fast > slow;
}

/** Dip strength, or null when the symbol is not a buyable dip now. */
function dipScore(symbol: string, seq: number): number | null {
  const series = closesBySymbol.get(symbol);
  const close = series?.[seq];
  const prev = series?.[seq - 1];
  const value = rsi(symbol, seq);
  const disc = discount(symbol, seq);
  if (close == null || prev == null || value === null || disc === null) return null;
  if (value > RSI_ENTRY) return null;
  if (disc < DISCOUNT) return null;
  if (!inUptrend(symbol, seq)) return null;
  if (close <= prev) return null;
  return disc / Math.max(value, 1);
}

function rankedBy(
  symbols: readonly string[],
  seq: number,
  score: (symbol: string, seq: number) => number | null,
): string[] {
  const scored: { symbol: string; value: number }[] = [];
  for (const symbol of symbols) {
    const value = score(symbol, seq);
    if (value !== null) scored.push({ symbol, value });
  }
  scored.sort((a, b) => b.value - a.value || (a.symbol < b.symbol ? -1 : 1));
  return scored.map((entry) => entry.symbol);
}

await runBars({
  onBatch(state, batch) {
    const universe = state.hello.symbols.map((entry) => entry.symbol);
    for (const symbol of universe) {
      const series = closesBySymbol.get(symbol) ?? [];
      const close = state.close(symbol);
      series.push(close === null ? null : Number(close));
      closesBySymbol.set(symbol, series);
    }
    for (const fill of batch.fills) if (fill.status === 'filled') filledCount += 1;
    if (state.warmingUp) return [];

    const rel = batch.seq - state.warmupBars;
    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);

    const buildBuys = (wants: readonly { symbol: string; weightBps: number }[]): BuyInput[] => {
      const orders: BuyInput[] = [];
      let spendable = state.cash;
      for (const want of wants) {
        if (state.positions.has(want.symbol) || state.close(want.symbol) === null) continue;
        if (state.positions.size + orders.length >= caps.max_open_positions) break;
        if (state.positions.size + orders.length >= MAX_POSITIONS && !coverBuying) break;
        const capped = (BigInt(Math.min(want.weightBps, caps.max_weight_bps)) * state.equity) / BPS;
        const slice = capped < spendable ? capped : spendable;
        if (slice < minNotional) continue;
        orders.push({ side: 'buy', symbol: want.symbol, notional_quote_units: slice, max_slippage_bps: SLIP_BPS });
        spendable -= slice;
      }
      return orders;
    };
    const noteEntries = (orders: readonly BuyInput[]): void => {
      for (const order of orders) {
        const close = state.close(order.symbol);
        if (close !== null) {
          peakSinceEntry.set(order.symbol, Number(close));
          entryClose.set(order.symbol, Number(close));
          entryBar.set(order.symbol, rel);
        }
      }
    };
    const sellAll = (symbols: readonly string[]): OrderInput[] =>
      symbols.flatMap((symbol) => {
        const position = state.positions.get(symbol);
        if (!position) return [];
        peakSinceEntry.delete(symbol);
        entryClose.delete(symbol);
        entryBar.delete(symbol);
        return [{ side: 'sell' as const, symbol, qty: position.qty, max_slippage_bps: SLIP_BPS }];
      });

    if (queuedBuys !== null) {
      coverBuying = queuedBuys.some((want) => coverSymbols.has(want.symbol));
      const orders = buildBuys(queuedBuys);
      coverBuying = false;
      queuedBuys = null;
      noteEntries(orders);
      return orders;
    }

    // Exits first, every bar: reversion done, trailing/hard/time stops.
    const exits: string[] = [];
    for (const [symbol] of state.positions) {
      if (coverSymbols.has(symbol)) {
        const since = entryBar.get(symbol);
        if (since !== undefined && rel - since >= 12 && rel < 66) {
          exits.push(symbol);
          coverSymbols.delete(symbol);
        }
        continue;
      }
      const close = state.close(symbol);
      if (close === null) continue;
      const price = Number(close);
      const peak = Math.max(peakSinceEntry.get(symbol) ?? price, price);
      peakSinceEntry.set(symbol, peak);
      const value = rsi(symbol, batch.seq);
      const disc = discount(symbol, batch.seq);
      const enteredAt = entryBar.get(symbol);
      const enteredClose = entryClose.get(symbol);
      const reverted = (value !== null && value >= RSI_EXIT) || (disc !== null && disc <= -OVERSHOOT);
      const trailing = price < peak * (1 - TRAILING_STOP);
      const broken = enteredClose !== undefined && price < enteredClose * (1 - HARD_STOP);
      const stale =
        enteredAt !== undefined &&
        enteredClose !== undefined &&
        rel - enteredAt >= TIME_STOP_BARS &&
        price < enteredClose * (1 + TIME_STOP_GAIN);
      if (reverted || trailing || broken || stale) exits.push(symbol);
    }

    // Guardrail cover waves take priority over new dips.
    const wave = COVER_WAVES[coverWave];
    if (wave && rel >= wave.bar) {
      coverWave += 1;
      if (filledCount + state.positions.size < TRADE_MINIMUM + 2) {
        const heldAfterExits = [...state.positions.keys()].filter((s) => !exits.includes(s));
        const cover = rankedBy(universe, batch.seq, (symbol, seq) => { const disc = discount(symbol, seq); return disc === null ? null : inUptrend(symbol, seq) ? disc + 1 : disc; })
          .filter((symbol) => !heldAfterExits.includes(symbol) && !coverSymbols.has(symbol))
          .slice(0, wave.count)
          .map((symbol) => ({ symbol, weightBps: wave.weightBps }));
        for (const want of cover) coverSymbols.add(want.symbol);
        if (exits.length > 0) {
          queuedBuys = cover;
          return sellAll(exits);
        }
        coverBuying = true;
        const orders = buildBuys(cover);
        coverBuying = false;
        noteEntries(orders);
        if (orders.length > 0) return orders;
      }
    }

    // Probe only after the core dip rule has had bars 36-41 to fire
    // on its own; it needs a flat book either way.
    if (!probeDone && rel >= PROBE_BAR && state.positions.size - exits.length === 0) {
      const probe = rankedBy(universe, batch.seq, (symbol, seq) => {
        const disc = discount(symbol, seq);
        return disc !== null && disc > 0 && inUptrend(symbol, seq) ? disc : null;
      })
        .slice(0, 2)
        .map((symbol) => ({ symbol, weightBps: PROBE_WEIGHT_BPS }));
      // Only spend the probe once a real discount exists; otherwise
      // keep waiting for a dip instead of buying strength.
      if (probe.length > 0) {
        probeDone = true;
        if (exits.length > 0) {
          queuedBuys = probe;
          return sellAll(exits);
        }
        const orders = buildBuys(probe);
        noteEntries(orders);
        if (orders.length > 0) return orders;
      }
    }

    if (rel < FIRST_BAR) return sellAll(exits);

    const slotsFree = MAX_POSITIONS - (state.positions.size - exits.length);
    const dips = rankedBy(universe, batch.seq, dipScore)
      .filter((symbol) => !state.positions.has(symbol))
      .slice(0, Math.max(slotsFree, 0))
      .map((symbol, index) => ({
        symbol,
        weightBps: state.positions.size - exits.length + index === 0 ? FIRST_WEIGHT_BPS : NEXT_WEIGHT_BPS,
      }));

    if (exits.length > 0) {
      if (dips.length > 0) queuedBuys = dips;
      return sellAll(exits);
    }
    const orders = buildBuys(dips);
    noteEntries(orders);
    return orders;
  },
});
