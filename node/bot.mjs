import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SYMBOLS = ['SPY', 'QQQ', 'AAPL', 'NVDA', 'MSFT'];
const API = 'https://api.predicted.gg';
const START = Date.parse('2026-12-23T04:13:00Z');
const END = Date.parse('2026-12-30T22:13:00Z');
const CALENDAR = {
  '2026-12-23': '21:00', '2026-12-24': '18:00', '2026-12-26': '21:00',
  '2026-12-29': '21:00', '2026-12-30': '21:00',
};
const STATE = process.env.BOT_STATE || fileURLToPath(new URL('../bot-state.json', import.meta.url));
const DRY = process.env.DRY_RUN === '1';
const ONCE = process.env.ONCE === '1';
const interval = Number(process.env.POLL_INTERVAL_SEC || 300);
const commit = process.env.RACE_COMMIT8;
let state;
let orders = [];

const array = value => Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : [];
const number = value => { const n = Number(value); return Number.isFinite(n) ? n : NaN; };
const qtyOf = p => number(p?.qty ?? p?.quantity ?? 0);
const symbolOf = p => p?.symbol ?? p?.instrument?.symbol;
const clamp = n => Math.max(-1, Math.min(1, n));
const floorQty = n => Math.floor((n + 1e-10) * 1e6) / 1e6;
const fillClient = f => f.client_order_id ?? f.order?.client_order_id;
const fillQty = f => Math.abs(number(f.qty ?? f.quantity));

export function sessionAt(now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const end = CALENDAR[day];
  if (!end || now < START || now > END) return null;
  const open = Date.parse(`${day}T14:30:00Z`);
  const close = Date.parse(`${day}T${end}:00Z`);
  return now >= open && now < close ? { day, open, close } : null;
}

export function signal(closes) {
  if (closes.length < 48) return 0;
  const ema = period => closes.slice(1).reduce((v, p) => v + 2 / (period + 1) * (p - v), closes[0]);
  const slow = ema(48);
  const ret = closes.at(-1) / closes.at(-17) - 1;
  const score = clamp((ema(12) - slow) / slow * 40 + ret * 6);
  return Math.abs(score) < 0.15 ? 0 : score;
}

async function save() {
  if (DRY) return;
  await mkdir(dirname(resolve(STATE)), { recursive: true });
  await writeFile(`${STATE}.tmp`, JSON.stringify(state) + '\n', { mode: 0o600 });
  await rename(`${STATE}.tmp`, STATE);
}

async function api(path, body) {
  if (!process.env.CT_API_KEY) throw new Error('CT_API_KEY is required');
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${process.env.CT_API_KEY}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`predicted ${path}: HTTP ${response.status}`);
  return response.json();
}

async function prices(symbol) {
  try {
    const response = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=15m&range=5d`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EquityRace/1.0)' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const result = (await response.json())?.chart?.result?.[0];
    const price = number(result?.meta?.regularMarketPrice);
    const closes = (result?.indicators?.quote?.[0]?.close || [])
      .filter(x => x !== null && x !== undefined).map(number).filter(x => Number.isFinite(x) && x > 0);
    return price > 0 && Number.isFinite(price) && closes.length >= 48 ? { price, closes } : null;
  } catch { return null; }
}

async function order(symbol, side, amount, equity) {
  if (!sessionAt(Date.now())) throw new Error('Session ended before order submission');
  if (state.sequence >= Number.MAX_SAFE_INTEGER) throw new Error('Order sequence exhausted');
  if (!commit || !/^[0-9a-f]{8}$/.test(commit)) throw new Error('RACE_COMMIT8 must be eight lowercase hex characters');
  if (amount.qty !== undefined && !(amount.qty > 0)) return null;
  if (amount.notional !== undefined && !(amount.notional >= 0.01 && amount.notional <= equity * 0.30 + 0.001)) return null;
  const client_order_id = `mf1.${commit}.${++state.sequence}`;
  await save(); // Reserve before POST: even ambiguous network failures never reuse an ID.
  const body = { client_order_id, symbol, asset_class: 'stock', side, type: 'market', ...amount, time_in_force: 'day' };
  if (DRY) { orders.push({ ...body, dry_run: true }); return client_order_id; }
  await api('/v1/orders', body);
  orders.push(body);
  return client_order_id;
}

async function load() {
  try {
    const candidate = JSON.parse(await readFile(STATE, 'utf8'));
    if (!candidate || !Number.isSafeInteger(candidate.sequence) || candidate.sequence < 0 || !Number.isFinite(candidate.peak) || candidate.peak < 0 || !Number.isFinite(candidate.pauseUntil)) {
      throw new Error('Invalid persisted state; refusing to risk duplicate order IDs');
    }
    state = candidate;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { sequence: 0, peak: 0, pauseUntil: 0, guarantee: false, roundTrip: null };
  }
}

export async function tick() {
  orders = [];
  const now = Date.now();
  const time = new Date(now).toISOString();
  const session = sessionAt(now);
  if (!session) { console.log(JSON.stringify({ time, status: 'outside_session' })); return; }
  let equity;
  let weights = {};
  try {
    if (!state) await load();
    const [account, rawPositions, rawFills, rawInstruments, quotes] = await Promise.all([
      api('/v1/account'), api('/v1/positions'), api('/v1/fills'),
      api('/v1/instruments?asset_class=stock'), Promise.all(SYMBOLS.map(prices)),
    ]);
    equity = number(account.equity ?? account.account?.equity);
    if (!(equity > 0) || !Number.isFinite(equity)) throw new Error('Invalid account equity');
    const positions = array(rawPositions);
    if (positions.some(p => !Number.isFinite(qtyOf(p)))) throw new Error('Invalid position quantity');
    const fills = array(rawFills).filter(f => {
      const t = Date.parse(f.filled_at ?? f.executed_at ?? f.timestamp ?? f.created_at);
      return t >= START && t <= END && (!f.asset_class || f.asset_class === 'stock');
    });
    const instruments = new Map(array(rawInstruments).map(i => [symbolOf(i), i.shortable === true]));
    const market = new Map(SYMBOLS.map((s, i) => [s, quotes[i]]));
    if (state.pauseUntil && now >= state.pauseUntil) {
      state.pauseUntil = 0;
      state.peak = equity; // Begin a new risk epoch after the full cooldown.
    }
    state.peak = Math.max(state.peak, equity);
    if (!state.pauseUntil && equity < state.peak * 0.98) state.pauseUntil = now + 60 * 60000;
    const remaining = session.close - now;
    const flatten = remaining <= 20 * 60000 || state.pauseUntil > now;
    const factor = remaining <= 45 * 60000 ? 0.25 : remaining <= 90 * 60000 ? 0.5 : 1;
    for (const symbol of SYMBOLS) {
      let w = market.get(symbol) ? signal(market.get(symbol).closes) * 0.22 : 0;
      if (!instruments.get(symbol)) w = Math.max(0, w);
      weights[symbol] = w;
    }
    const gross = Object.values(weights).reduce((sum, w) => sum + Math.abs(w), 0);
    for (const symbol of SYMBOLS) weights[symbol] *= flatten ? 0 : factor * Math.min(1, 0.60 / (gross || 1));
    if (fills.length < 12 && session.day >= '2026-12-26' && remaining < 120 * 60000) state.guarantee = true;
    if (fills.length >= 14) state.guarantee = false;
    const guaranteeActive = state.guarantee && remaining > 25 * 60000 && !flatten;
    await save();

    // Flatten includes every held symbol, and bypasses the ordinary rebalance dust threshold.
    const universe = new Set([...SYMBOLS, ...positions.map(symbolOf).filter(Boolean)]);
    for (const symbol of universe) {
      const position = positions.find(p => symbolOf(p) === symbol);
      const held = position ? qtyOf(position) : 0;
      const quote = market.get(symbol);
      if (!flatten && symbol === 'SPY' && (guaranteeActive || state.roundTrip)) continue;
      if (!flatten && !quote) continue; // Failed Yahoo symbols are skipped this tick.
      const price = quote?.price ?? number(position?.current_price ?? position?.market_price ??
        (held ? Math.abs(number(position?.market_value) / held) : NaN));
      if (!(price > 0)) continue;
      const delta = (weights[symbol] || 0) * equity - held * price;
      if (!flatten && Math.abs(delta) < Math.max(25, equity * 0.003)) continue;
      if (flatten && held === 0) continue;
      const capped = Math.min(Math.abs(delta), equity * 0.30);
      if (delta > 0) {
        if (flatten) await order(symbol, 'buy', { qty: floorQty(Math.min(Math.abs(held), capped / price)) }, equity);
        else await order(symbol, 'buy', { notional: Math.floor(capped * 100) / 100 }, equity);
      } else if (delta < 0) {
        if (held <= 0 && !instruments.get(symbol)) continue;
        const qty = floorQty(Math.min(capped / price, held > 0 ? held : Infinity));
        await order(symbol, 'sell', { qty }, equity);
      }
    }

    // Use actual buy fills, not an estimated price, to size the alternating sell.
    // While outstanding, SPY's strategy rebalance is suspended to avoid competing orders.
    if (flatten) { state.roundTrip = null; }
    else if (state.roundTrip) {
      const rt = state.roundTrip;
      const bought = fills.filter(f => fillClient(f) === rt.buy).reduce((sum, f) => sum + fillQty(f), 0);
      const sold = fills.filter(f => (rt.sells || []).includes(fillClient(f))).reduce((sum, f) => sum + fillQty(f), 0);
      if (bought > 0 && sold >= bought - 0.000001) state.roundTrip = null;
      else if (bought > (rt.submitted || 0) + 0.000001 && market.get('SPY')) {
        const price = market.get('SPY').price;
        const held = qtyOf(positions.find(p => symbolOf(p) === 'SPY'));
        const qty = floorQty(Math.min(bought - (rt.submitted || 0), Math.max(0, held), equity * 0.30 / price));
        if (qty > 0) {
          const id = await order('SPY', 'sell', { qty }, equity);
          if (id) { rt.sells.push(id); rt.submitted += qty; }
        }
      }
    } else if (guaranteeActive && market.get('SPY') && equity * 0.30 >= 50 &&
      qtyOf(positions.find(p => symbolOf(p) === 'SPY')) >= 0) {
      const id = await order('SPY', 'buy', { notional: 50 }, equity);
      if (id) state.roundTrip = { buy: id, sells: [], submitted: 0 };
    }
    await save();
    console.log(JSON.stringify({ time, equity, weights, windowFills: fills.length, pauseUntil: state.pauseUntil, orders }));
  } catch (error) {
    console.log(JSON.stringify({ time, equity, weights, orders, error: error.message }));
  }
}

async function main() {
  if (!(interval > 0) || !Number.isFinite(interval)) throw new Error('POLL_INTERVAL_SEC must be positive');
  do {
    await tick();
    if (!ONCE) await new Promise(resolve => setTimeout(resolve, interval * 1000));
  } while (!ONCE);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
